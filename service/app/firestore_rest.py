"""Minimal Firestore access over REST (lighter than firebase-admin, which
matters on a 512 MB free server).

Server credentials: set FIREBASE_SERVICE_ACCOUNT to the full JSON of a
service-account key. For local tests, FIRESTORE_EMULATOR_HOST is used instead.
"""
from __future__ import annotations

import base64
import datetime as dt
import json
import os

import requests

PROJECT = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
EMULATOR = os.environ.get("FIRESTORE_EMULATOR_HOST", "").strip()
_SA = os.environ.get("FIREBASE_SERVICE_ACCOUNT", "").strip()
_creds = None


def enabled() -> bool:
    return bool(PROJECT and (EMULATOR or _SA))


def problem() -> str | None:
    """Plain-language reason the database link is off (never reveals the key)."""
    if not PROJECT:
        return "FIREBASE_PROJECT_ID is not set (it should be dgi-readaloud)."
    if EMULATOR:
        return None
    if not _SA:
        names = [k for k in os.environ if "FIREBASE" in k.upper() or "SERVICE" in k.upper()]
        return ("FIREBASE_SERVICE_ACCOUNT is not set. Variables with similar names: "
                + (", ".join(repr(n) for n in names) or "none") + ". Check spelling and spaces.")
    try:
        info = json.loads(_SA)
    except ValueError:
        return "FIREBASE_SERVICE_ACCOUNT is not valid JSON. Copy key.json again as one line and paste it."
    if info.get("type") != "service_account" or "private_key" not in info:
        return "FIREBASE_SERVICE_ACCOUNT is JSON but not a service-account key."
    if info.get("project_id") != PROJECT:
        return f"The key is for project {info.get('project_id')!r} but FIREBASE_PROJECT_ID is {PROJECT!r}."
    try:
        _headers()
    except Exception as e:
        return f"The key was rejected by Google: {type(e).__name__}."
    return None


def _base() -> str:
    host = f"http://{EMULATOR}" if EMULATOR else "https://firestore.googleapis.com"
    return f"{host}/v1/projects/{PROJECT}/databases/(default)/documents"


def _headers() -> dict:
    global _creds
    if EMULATOR:
        return {"Authorization": "Bearer owner"}       # emulator: admin access
    if _creds is None:
        from google.oauth2 import service_account
        _creds = service_account.Credentials.from_service_account_info(
            json.loads(_SA), scopes=["https://www.googleapis.com/auth/datastore"])
    if not _creds.valid:
        from google.auth.transport.requests import Request
        _creds.refresh(Request())
    return {"Authorization": f"Bearer {_creds.token}"}


# ---- value encoding ---------------------------------------------------------
def _enc(v):
    if v is None:
        return {"nullValue": None}
    if isinstance(v, bool):
        return {"booleanValue": v}
    if isinstance(v, int):
        return {"integerValue": str(v)}
    if isinstance(v, float):
        return {"doubleValue": v}
    if isinstance(v, str):
        return {"stringValue": v}
    if isinstance(v, dt.datetime):
        return {"timestampValue": v.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")}
    if isinstance(v, (list, tuple)):
        return {"arrayValue": {"values": [_enc(x) for x in v]}}
    if isinstance(v, dict):
        return {"mapValue": {"fields": {k: _enc(x) for k, x in v.items()}}}
    raise TypeError(f"Can't store {type(v)}")


def _dec(v):
    (kind, val), = v.items()
    if kind == "integerValue":
        return int(val)
    if kind == "bytesValue":
        return base64.b64decode(val)
    if kind == "mapValue":
        return {k: _dec(x) for k, x in val.get("fields", {}).items()}
    if kind == "arrayValue":
        return [_dec(x) for x in val.get("values", [])]
    return val


def get(path: str) -> dict | None:
    r = requests.get(f"{_base()}/{path}", headers=_headers(), timeout=30)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return {k: _dec(v) for k, v in r.json().get("fields", {}).items()}


def set_doc(path: str, data: dict) -> None:
    r = requests.patch(f"{_base()}/{path}", headers=_headers(), timeout=30,
                       json={"fields": {k: _enc(v) for k, v in data.items()}})
    r.raise_for_status()


def update(path: str, data: dict) -> None:
    """Change some fields of an EXISTING document (never creates one)."""
    params = [("updateMask.fieldPaths", k) for k in data] + [("currentDocument.exists", "true")]
    r = requests.patch(f"{_base()}/{path}", headers=_headers(), params=params, timeout=30,
                       json={"fields": {k: _enc(v) for k, v in data.items()}})
    r.raise_for_status()


def now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)
