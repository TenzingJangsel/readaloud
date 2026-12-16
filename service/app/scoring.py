"""Turns features into a result a teacher can use.

Until real teacher labels exist, results come from simple, explainable rules
(thresholds.json). After the pilot, training/train.py writes models/model.joblib
(a model that predicts Poor / Intermediate / Good from the same features); the
service then uses it for the level guess, while the rules still explain *why*.
"""
from __future__ import annotations

import json
import os

import joblib
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
THRESHOLDS = json.load(open(os.path.join(ROOT, "thresholds.json")))
MODEL_PATH = os.path.join(ROOT, "models", "model.joblib")
_bundle = joblib.load(MODEL_PATH) if os.path.exists(MODEL_PATH) else None
LEVELS = ["poor", "intermediate", "good"]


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


def score(f: dict) -> dict:
    concerns, borderline = _concerns(f)
    quality = []
    if f["pause_ratio"] < THRESHOLDS["min_pause_ratio"]:
        quality.append("Almost no silence was found, so background noise may be hiding pauses.")
    if f["wpm"] > THRESHOLDS["max_plausible_wpm"] or (f.get("accuracy") is not None and f["skipped"] > 0.3 * f["words_total"]):
        quality.append("The recording is much shorter than the passage. The student may have stopped early or skipped lines.")
    if f["voiced_frames"] < 200:
        quality.append("Very little voice was detected. The recording may be too quiet.")

    probs = None
    if _bundle is not None and all(f.get(k) is not None for k in _bundle["features"]):
        x = np.array([[f[k] for k in _bundle["features"]]], dtype=float)
        p = _bundle["model"].predict_proba(x)[0]
        probs = {lvl: round(float(p[list(_bundle["model"].classes_).index(lvl)]), 2)
                 for lvl in LEVELS if lvl in _bundle["model"].classes_}
        level = max(probs, key=probs.get)
        confident = probs[level] >= 0.55
        source = "model"
    else:
        # Starting rules: none -> good, one -> intermediate, two or more -> poor.
        n = len(concerns)
        level = "good" if n == 0 else "intermediate" if n == 1 else "poor"
        confident = borderline == 0 or n >= 2
        source = "rules"

    if quality:
        status = "unsure"
    elif level == "poor" or (level == "intermediate" and source == "rules" and concerns):
        status = "listen"
    elif not confident:
        status = "unsure"
    else:
        status = "ok"

    return {
        "status": status,            # triage: ok | listen | unsure
        "level_guess": level,        # poor | intermediate | good (a suggestion for the teacher)
        "probs": probs,
        "concerns": concerns,
        "quality": quality,
        "source": source,
    }
