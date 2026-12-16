"""The 5-tier model's inputs, computed exactly as in v4_improved_pipeline/audio_features.py
(the script the model's data was made with), so training and the live app match:

  wpm              passage words / duration after trimming silence (top_db=25) * 60
  accuracy         % of passage words matched in the transcript (difflib)
  pause_placement  % of pauses (>= 0.25 s) that fall at punctuation
  pitch_variance   variance of voiced pitch in Hz^2 (pyin, C2..C7)
  log_pitch_variance  log(1 + pitch_variance)   <- the model uses this one (v4)

Difference from the original: the transcript comes from Groq's Whisper instead of
local tiny.en (which doesn't fit in the free server's memory). Groq is more accurate,
so 'accuracy' reads a little higher; on the 38 real recordings even +15 points
changed at most 2 tiers, because accuracy carries only ~18% of the model's weight.
"""
from __future__ import annotations

import difflib
import re

import librosa
import numpy as np

TARGET_SR = 16000
TOP_DB = 25
PAUSE_THRESHOLD_SEC = 0.25
MODEL_FEATURES = ["wpm", "accuracy", "pause_placement", "log_pitch_variance"]


def normalize_word(w: str) -> str:
    return re.sub(r"[^a-z0-9']", "", w.lower()).strip("'")


def passage_tokens(paragraphs: list[str]) -> list[tuple[str, bool]]:
    tokens = []
    for tok in " ".join(paragraphs).split():
        norm = normalize_word(tok)
        has_punct = bool(re.search(r"[.,!?;:]$", tok.strip('"')))
        if norm:
            tokens.append((norm, has_punct))
    return tokens


def acoustic(y_16k: np.ndarray, word_count: int, keep_f0: dict | None = None) -> dict:
    y, _ = librosa.effects.trim(y_16k, top_db=TOP_DB)
    duration = float(librosa.get_duration(y=y, sr=TARGET_SR))
    if duration <= 0:
        raise ValueError("No speech detected in the recording.")
    f0, _, _ = librosa.pyin(y, fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C7"), sr=TARGET_SR)
    voiced = f0[~np.isnan(f0)]
    del f0
    if keep_f0 is not None:
        keep_f0["voiced"] = voiced
    return {
        "duration": round(duration, 2),
        "wpm": round(word_count / duration * 60.0, 2),
        "pitch_variance": round(pv := (float(np.var(voiced)) if len(voiced) else 0.0), 2),
        "log_pitch_variance": round(float(np.log1p(pv)), 4),
    }


def words_and_pauses(tokens: list[tuple[str, bool]], words: list[dict]) -> dict:
    spoken = [(normalize_word(w["word"]), float(w["start"]), float(w["end"])) for w in words]
    spoken = [s for s in spoken if s[0]]
    ref = [t[0] for t in tokens]
    hyp = [s[0] for s in spoken]

    matcher = difflib.SequenceMatcher(None, ref, hyp)
    correct = 0
    hyp_to_ref = {}
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            correct += i2 - i1
            for k in range(i2 - i1):
                hyp_to_ref[j1 + k] = i1 + k
        elif tag == "replace":
            for j in range(j1, j2):
                rel = (j - j1) / max(1, j2 - j1)
                hyp_to_ref[j] = min(len(tokens) - 1, i1 + int(rel * (i2 - i1)))

    correct_pauses = hesitation_pauses = 0
    for idx in range(len(spoken) - 1):
        if spoken[idx + 1][1] - spoken[idx][2] >= PAUSE_THRESHOLD_SEC:
            r = hyp_to_ref.get(idx)
            if r is not None and tokens[r][1]:
                correct_pauses += 1
            else:
                hesitation_pauses += 1
    total = correct_pauses + hesitation_pauses
    return {
        "accuracy": round(min(100.0, max(0.0, correct / len(ref) * 100.0)) if ref else 0.0, 2),
        "pause_placement": round(correct_pauses / total * 100.0 if total else 100.0, 2),
        "correct_pauses": correct_pauses,
        "hesitation_pauses": hesitation_pauses,
    }


def model_inputs(y_16k: np.ndarray, paragraphs: list[str], words: list[dict] | None,
                 keep_f0: dict | None = None) -> dict:
    tokens = passage_tokens(paragraphs)
    out = acoustic(y_16k, len(tokens), keep_f0)
    if words:
        out.update(words_and_pauses(tokens, words))
    return out
