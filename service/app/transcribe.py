"""Speech recognition through Groq's hosted Whisper (word timings).

Set GROQ_API_KEY on the server to turn it on. Without it, the service still
works and just skips the word-accuracy features.
"""
from __future__ import annotations

import os

import requests

GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
GROQ_BASE_URL = os.environ.get("GROQ_BASE_URL", "https://api.groq.com/openai/v1").rstrip("/")
GROQ_MODEL = os.environ.get("GROQ_MODEL", "whisper-large-v3-turbo")


def enabled() -> bool:
    return bool(GROQ_API_KEY)


def transcribe_words(path: str, prompt: str | None = None) -> list[dict]:
    """Returns [{'word','start','end'}]. The optional prompt lists only the passage's
    names (as in the v4 pipeline), never the whole text: that would push Whisper to
    'hear' the correct words even when they were misread."""
    with open(path, "rb") as fh:
        r = requests.post(
            f"{GROQ_BASE_URL}/audio/transcriptions",
            headers={"Authorization": f"Bearer {GROQ_API_KEY}"},
            files={"file": (os.path.basename(path), fh)},
            data=[("model", GROQ_MODEL), ("language", "en"), ("temperature", "0"),
                  ("response_format", "verbose_json"), ("timestamp_granularities[]", "word")]
                 + ([("prompt", prompt)] if prompt else []),
            timeout=60,
        )
    if r.status_code != 200:
        raise RuntimeError(f"Speech recognition failed ({r.status_code}).")
    body = r.json()
    words = body.get("words")
    if words is None:   # some providers nest words inside segments
        words = [w for s in body.get("segments", []) for w in s.get("words", [])]
    return words or []
