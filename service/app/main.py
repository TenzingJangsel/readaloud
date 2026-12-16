"""Read-Aloud Assessment analysis service.

GET  /passages                 passage list with word counts
GET  /health
POST /analyze-recording        {recording_id}: (live mode) reads the audio from
                               Firestore, writes teacher-only results to
                               analysis/{id}, returns only {"status": ...}.
                               Students never receive their results this way.
POST /analyze                  multipart audio + passage_id -> full result.
                               Demo mode; in live mode teachers only.
POST /compress                 shrink a recording to fit in a database document
"""
from __future__ import annotations

import base64
import gc
import json
import os
import subprocess
import tempfile
import threading

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from . import firestore_rest as fs
from . import transcribe
from .align import word_features
from .extract import extract_features, load_audio
from .features_v3 import model_inputs
from .scoring import score

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PASSAGES = json.load(open(os.path.join(ROOT, "passages.json"), encoding="utf-8"))
for p in PASSAGES:
    p["word_count"] = sum(len(par.split()) for par in p["paragraphs"])
PASSAGE_BY_ID = {p["id"]: p for p in PASSAGES}

MAX_BYTES = 15 * 1024 * 1024
FIREBASE_PROJECT_ID = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
AUTH_EMULATOR = os.environ.get("FIREBASE_AUTH_EMULATOR_HOST", "").strip()
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "*").split(",") if o.strip()]

# One analysis at a time keeps memory under the free server's 512 MB.
_analysis_lock = threading.Lock()

app = FastAPI(title="Read-Aloud Assessment")


@app.middleware("http")
async def errors_as_json(request, call_next):
    """Unexpected errors become a readable JSON message. Registered before CORS, so CORS
    wraps it and the browser can read the message instead of 'Failed to fetch'."""
    try:
        return await call_next(request)
    except Exception as e:
        import traceback
        traceback.print_exc()
        return JSONResponse({"detail": f"Server error: {type(e).__name__}: {e}"[:300]}, status_code=500)


app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS,
                   allow_methods=["GET", "POST"], allow_headers=["*"])


def _claims(authorization: str | None) -> dict | None:
    """Verified Firebase sign-in, or None when the service runs without Firebase (demo)."""
    if not FIREBASE_PROJECT_ID:
        return None
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in first.")
    token = authorization[7:]
    try:
        if AUTH_EMULATOR:   # local testing: emulator tokens are unsigned
            payload = token.split(".")[1]
            claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        else:
            from google.auth.transport import requests as g_requests
            from google.oauth2 import id_token
            claims = id_token.verify_firebase_token(token, g_requests.Request(), audience=FIREBASE_PROJECT_ID)
    except Exception:
        raise HTTPException(401, "Sign-in expired. Please sign in again.")
    if not claims:
        raise HTTPException(401, "Sign in first.")
    return claims


def _trimmed_copy(path: str, start: float | None, end: float | None) -> str | None:
    """The student's trimmed selection as a new WAV file, or None if not trimmed."""
    if start is None and end is None:
        return None
    start = max(0.0, float(start or 0))
    if end is not None and float(end) - start < 3:
        raise ValueError("The trimmed recording is shorter than 3 seconds.")
    out = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", path, "-ss", f"{start:.2f}"]
    if end is not None:
        cmd += ["-to", f"{float(end):.2f}"]
    subprocess.run(cmd + ["-ac", "1", "-ar", "16000", out], check=True)
    return out


GOOGLE_DOMAIN = os.environ.get("GOOGLE_DOMAIN", "academy.bt").lower()


def _is_teacher(claims: dict) -> bool:
    """ID accounts carry role=teacher; Google accounts must be on the teacher list."""
    if claims.get("role") == "teacher":
        return True
    email = (claims.get("email") or "").lower()
    if claims.get("email_verified") and email.endswith("@" + GOOGLE_DOMAIN) and fs.enabled():
        try:
            return fs.get(f"teachers/{email}") is not None
        except Exception:
            return False
    return False


def _analyze_path(path: str, passage: dict, trim: tuple | None = None) -> dict:
    trimmed = _trimmed_copy(path, *trim) if trim else None
    try:
        out = _analyze_whole(trimmed or path, passage)
    finally:
        if trimmed:
            os.remove(trimmed)
    offset = float(trim[0] or 0) if trimmed else 0.0
    if offset:   # pause times relative to the original recording, for the teacher's waveform
        out["features"]["pause_segments"] = [{"start": round(p["start"] + offset, 2), "end": round(p["end"] + offset, 2)}
                                             for p in out["features"]["pause_segments"]]
    out["features"]["trim"] = {"start": trim[0], "end": trim[1]} if trimmed else None
    return out


def _analyze_whole(path: str, passage: dict) -> dict:
    with _analysis_lock:
        y = load_audio(path)
        words, asr_error = None, None
        if transcribe.enabled():
            try:
                words = transcribe.transcribe_words(path, passage.get("asr_prompt"))
            except Exception as e:      # keep the acoustic result if recognition fails
                asr_error = str(e)
        # One pitch pass (the 5-tier model's), reused for the expression measure: saves ~150 MB.
        f0 = {}
        inputs = model_inputs(y, passage["paragraphs"], words, keep_f0=f0)
        features = extract_features(y, passage["word_count"], voiced_f0=f0.get("voiced"))
        del y, f0
        if words:
            features.update(word_features(passage["paragraphs"], words))
        features["model_inputs"] = inputs
        result = score(features)
        gc.collect()
        if asr_error:
            result["quality"].append(f"Word accuracy unavailable: {asr_error}")
        return {"features": features, "result": result}


def _tmp_from_bytes(data: bytes, suffix: str) -> str:
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        return tmp.name


@app.get("/health")
def health():
    problem = fs.problem()
    out = {"ok": True, "word_accuracy": transcribe.enabled(), "live": fs.enabled() and problem is None}
    if problem:
        out["live_problem"] = problem
    if not transcribe.enabled():
        out["word_accuracy_problem"] = "GROQ_API_KEY is not set."
    return out


@app.get("/passages")
def passages():
    return PASSAGES


class RecordingRequest(BaseModel):
    recording_id: str


@app.post("/analyze-recording")
def analyze_recording(req: RecordingRequest, authorization: str | None = Header(default=None)):
    if not fs.enabled():
        raise HTTPException(503, "Server is not connected to the database (set FIREBASE_SERVICE_ACCOUNT).")
    claims = _claims(authorization) or {}
    rid = req.recording_id
    if not rid.replace("-", "").replace("_", "").isalnum():
        raise HTTPException(400, "Bad recording id.")
    rec = fs.get(f"recordings/{rid}")
    if not rec:
        raise HTTPException(404, "Recording not found.")
    uid = claims.get("user_id") or claims.get("sub")
    if rec.get("uid") != uid and not _is_teacher(claims):
        raise HTTPException(403, "Not your recording.")
    passage = PASSAGE_BY_ID.get(rec.get("passageId"))
    audio = fs.get(f"audio/{rid}")
    if not passage or not audio or not audio.get("data"):
        raise HTTPException(422, "Recording has no audio or an unknown passage.")

    path = _tmp_from_bytes(audio["data"], "." + (rec.get("ext") or "webm"))
    meta = {k: rec.get(k) for k in ("uid", "studentId", "className", "passageId", "week", "readNumber")}
    try:
        trim = (rec.get("trimStart"), rec.get("trimEnd"))
        out = _analyze_path(path, passage, trim if any(v is not None for v in trim) else None)
        if not fs.get(f"recordings/{rid}"):          # deleted while we were analysing
            return {"status": "gone"}
        fs.set_doc(f"analysis/{rid}", {**meta, **out, "analyzedAt": fs.now()})
        fs.update(f"recordings/{rid}", {"analysisStatus": "done"})
        return {"status": "done"}
    except Exception as e:      # record the failure so the teacher sees why, and can retry
        msg = str(e) if isinstance(e, ValueError) else f"Analysis failed ({type(e).__name__}). Try again."
        fs.set_doc(f"analysis/{rid}", {**meta, "features": None, "error": msg, "analyzedAt": fs.now(),
                                       "result": {"status": "unsure", "concerns": [], "quality": [msg]}})
        fs.update(f"recordings/{rid}", {"analysisStatus": "error"})
        return {"status": "error", "detail": msg}
    finally:
        os.remove(path)


@app.post("/analyze")
def analyze(audio: UploadFile = File(...), passage_id: str = Form(...),
            trim_start: float | None = Form(default=None), trim_end: float | None = Form(default=None),
            authorization: str | None = Header(default=None)):
    claims = _claims(authorization)
    if claims is not None and not _is_teacher(claims):
        raise HTTPException(403, "Results are released by your teacher.")
    passage = PASSAGE_BY_ID.get(passage_id)
    if not passage:
        raise HTTPException(400, "Unknown passage.")
    data = audio.file.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Recording is too large (15 MB max).")
    if not data:
        raise HTTPException(400, "Empty recording.")
    path = _tmp_from_bytes(data, os.path.splitext(audio.filename or "")[1] or ".webm")
    try:
        trim = (trim_start, trim_end) if trim_start is not None or trim_end is not None else None
        return {"passage_id": passage_id, **_analyze_path(path, passage, trim)}
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception:
        raise HTTPException(422, "Could not read this audio file.")
    finally:
        os.remove(path)


@app.post("/compress")
def compress(audio: UploadFile = File(...), authorization: str | None = Header(default=None)):
    """Shrink a recording (mono Opus, 24 kbps) so it fits in a database document."""
    _claims(authorization)
    data = audio.file.read()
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
