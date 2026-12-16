"""Turns features into a result a teacher can use.

The level (1 = Needs Support ... 5 = Fluent) comes from the 5-tier model in
models/model.joblib (trained by training/train.py on the v3 pipeline's data).
The rules in thresholds.json don't decide the level; they explain *why*, with
concrete things to work on.
"""
from __future__ import annotations

import json
import os

import joblib
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
THRESHOLDS = json.load(open(os.path.join(ROOT, "thresholds.json")))
MODEL_PATH = os.path.join(ROOT, "models", "model.joblib")
_bundle = joblib.load(MODEL_PATH) if os.path.exists(MODEL_PATH) else None
NAMES = {1: "Needs Support", 2: "Developing", 3: "Average", 4: "Good", 5: "Fluent"}


def _concerns(f: dict) -> tuple[list[dict], int]:
    t = THRESHOLDS
    concerns, borderline = [], 0

    def near(value, limit):
        return abs(value - limit) <= abs(limit) * t["borderline_margin"]

    # Accuracy (only when speech recognition ran)
    if f.get("accuracy") is not None:
        acc = f["accuracy"]
        if acc < t["accuracy_frustration"]:
            concerns.append({"key": "accuracy", "title": "Misreads words",
                             "detail": f"{acc*100:.0f}% of words read correctly ({f['words_correct']}/{f['words_total']}). "
                                       "Below 90% the passage is too hard to read independently."})
        elif acc < t["accuracy_independent"]:
            borderline += 1

    pace = f.get("wcpm", f["wpm"])
    if pace < t["slow_wpm"]:
        concerns.append({"key": "pace", "title": "Slow pace",
                         "detail": f"{pace:.0f} words/min. Try repeated reading of the same passage."})
    elif near(pace, t["slow_wpm"]):
        borderline += 1

    if f["long_pauses"] >= t["long_pauses"] or f["pause_ratio"] > t["pause_ratio"]:
        concerns.append({"key": "pauses", "title": "Hesitation",
                         "detail": f"{f['long_pauses']} long pauses, {f['pause_ratio']*100:.0f}% of reading time silent. "
                                   "Listen for words that cause stops."})
    elif f["long_pauses"] == t["long_pauses"] - 1:
        borderline += 1

    if f.get("stuck_pauses") is not None and f["stuck_pauses"] >= t["stuck_pauses"]:
        words = ", ".join(dict.fromkeys(f.get("stuck_words", [])))
        concerns.append({"key": "stuck", "title": "Gets stuck on words",
                         "detail": f"Stopped {f['stuck_pauses']} times before hard words: {words}. Practise these words."})
    if f.get("phrasing") is not None and f["choppy_pauses"] >= t["choppy_pauses"] \
            and f["phrasing"] < t["min_phrasing"]:
        concerns.append({"key": "phrasing", "title": "Choppy phrasing",
                         "detail": f"{f['choppy_pauses']} short pauses in the middle of phrases; only "
                                   f"{f['phrasing']*100:.0f}% of pauses at punctuation. Practise reading in phrases."})

    if f["pitch_sd_st"] < t["flat_pitch_sd_st"]:
        concerns.append({"key": "expression", "title": "Flat expression",
                         "detail": f"Pitch spread {f['pitch_sd_st']:.1f} semitones. Model reading the dialogue with expression."})
    elif near(f["pitch_sd_st"], t["flat_pitch_sd_st"]):
        borderline += 1

    return concerns, borderline


def tips(m: dict) -> list[str]:
    """'Focus on' list, same thresholds and wording as the v4 pipeline's feedback."""
    out = []
    if m.get("accuracy") is not None and m["accuracy"] < 90.0:
        out.append("word accuracy")
    if m.get("pause_placement") is not None and m["pause_placement"] < 80.0:
        out.append("reducing mid-sentence hesitations")
    if m["wpm"] < 115.0:
        out.append("reading pace")
    if m["pitch_variance"] < 300.0:
        out.append("vocal expression")
    return out


def rubric_guard(tier: int, m: dict) -> int:
    """v4 rule: careful, accurate readers with clean pause placement are not
    under-scored just because their pace is moderate (~115-135 WPM)."""
    if m["accuracy"] >= 90.0 and m["pause_placement"] >= 90.0 and m["wpm"] >= 115.0:
        if m["wpm"] >= 145.0 or m["pitch_variance"] >= 1500.0:
            return max(tier, 5 if m["accuracy"] >= 95.0 and m["pause_placement"] == 100.0 else 4)
        return max(tier, 4)
    return tier


def score(f: dict) -> dict:
    concerns, borderline = _concerns(f)
    m = f.get("model_inputs") or {}
    quality = []
    if f["pause_ratio"] < THRESHOLDS["min_pause_ratio"]:
        quality.append("Almost no silence was found, so background noise may be hiding pauses.")
    if f["wpm"] > THRESHOLDS["max_plausible_wpm"] or (f.get("accuracy") is not None and f["skipped"] > 0.3 * f["words_total"]):
        quality.append("The recording is much shorter than the passage. The student may have stopped early or skipped lines.")
    if f["voiced_frames"] < 200:
        quality.append("Very little voice was detected. The recording may be too quiet.")
    if f.get("accuracy") is not None and f["accuracy"] < 0.5:
        quality.append(f"Only {f['accuracy']*100:.0f}% of the passage was recognised. The student may have read a "
                       "different text, or the audio is unclear. Listen before scoring.")

    tier = probs = model_tier = None
    if _bundle is not None and all(m.get(k) is not None for k in _bundle["features"]):
        x = pd.DataFrame([[m[k] for k in _bundle["features"]]], columns=_bundle["features"], dtype=float)
        model = _bundle["model"]
        p = model.predict_proba(x)[0]
        probs = {int(c): round(float(v), 2) for c, v in zip(model.classes_, p)}
        tier = model_tier = int(model.classes_[int(np.argmax(p))])
        tier = rubric_guard(tier, m)     # may raise it; the model's own pick is kept as model_tier
    elif _bundle is not None:
        quality.append("Word accuracy is needed for the 1–5 level (set GROQ_API_KEY on the server).")

    confident = probs is not None and max(probs.values()) >= 0.5
    if quality or tier is None:
        status = "unsure"
    elif tier <= 2:
        status = "listen"
    elif not confident:
        status = "unsure"
    else:
        status = "ok"

    return {
        "status": status,              # triage: ok | listen | unsure
        "tier": tier,                  # 1..5 suggestion for the teacher
        "tier_name": NAMES.get(tier),
        "model_tier": model_tier,      # before the rubric guard
        "probs": probs,
        "tips": tips(m) if m.get("wpm") is not None else [],
        "concerns": concerns,
        "quality": quality,
        "source": "model" if tier is not None else "none",
    }
