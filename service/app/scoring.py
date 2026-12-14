"""Turns features into a result a teacher can use.

Until real teacher labels exist, results come from simple, explainable rules
(thresholds.json). Once you have labels, run training/train.py: it writes
models/model.joblib, and the service then uses the model for the flag while
the rules still explain *why*.
"""
from __future__ import annotations

import json
import os

import joblib
import numpy as np

from .extract import FEATURE_NAMES

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
THRESHOLDS = json.load(open(os.path.join(ROOT, "thresholds.json")))
MODEL_PATH = os.path.join(ROOT, "models", "model.joblib")
_model = joblib.load(MODEL_PATH) if os.path.exists(MODEL_PATH) else None


def _concerns(f: dict) -> tuple[list[dict], bool]:
    t = THRESHOLDS
    concerns, borderline = [], False

    def near(value, limit):
        return abs(value - limit) <= abs(limit) * t["borderline_margin"]

    if f["wpm"] < t["slow_wpm"]:
        concerns.append({"key": "pace", "title": "Slow pace",
                         "detail": f"{f['wpm']:.0f} words/min. Try repeated reading of the same passage."})
    elif near(f["wpm"], t["slow_wpm"]):
        borderline = True

    if f["long_pauses"] >= t["long_pauses"] or f["pause_ratio"] > t["pause_ratio"]:
        concerns.append({"key": "pauses", "title": "Hesitation",
                         "detail": f"{f['long_pauses']} long pauses, {f['pause_ratio']*100:.0f}% of reading time silent. "
                                   "Listen for words that cause stops."})
    elif f["long_pauses"] == t["long_pauses"] - 1:
        borderline = True

    if f["pitch_sd_st"] < t["flat_pitch_sd_st"]:
        concerns.append({"key": "expression", "title": "Flat expression",
                         "detail": f"Pitch spread {f['pitch_sd_st']:.1f} semitones. Model reading the dialogue with expression."})
    elif near(f["pitch_sd_st"], t["flat_pitch_sd_st"]):
        borderline = True

    return concerns, borderline


def score(f: dict) -> dict:
    concerns, borderline = _concerns(f)
    quality = []
    if f["pause_ratio"] < THRESHOLDS["min_pause_ratio"]:
        quality.append("Almost no silence was found, so background noise may be hiding pauses.")
    if f["wpm"] > THRESHOLDS["max_plausible_wpm"]:
        quality.append("The recording is much shorter than the passage. The student may have stopped early or skipped lines.")
    if f["voiced_frames"] < 200:
        quality.append("Very little voice was detected. The recording may be too quiet.")

    if _model is not None:
        x = np.array([[f[k] for k in FEATURE_NAMES]])
        classes = list(_model.classes_)
        p_listen = float(_model.predict_proba(x)[0][classes.index(1)])
        source = "model"
    else:
        # Rules: each concern adds weight; borderline adds a little.
        # 1 clear concern -> listen; only borderline -> unsure; none -> ok.
        p_listen = min(0.95, 0.15 + 0.5 * len(concerns) + (0.25 if borderline else 0))
        source = "rules"

    if quality:
        status = "unsure"
    elif p_listen >= 0.65:
        status = "listen"
    elif p_listen > 0.35:
        status = "unsure"
    else:
        status = "ok"

    return {
        "status": status,            # ok | listen | unsure
        "p_listen": round(p_listen, 2),
        "concerns": concerns,
        "quality": quality,
        "source": source,
    }
