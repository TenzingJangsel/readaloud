"""Feature extraction for read-aloud recordings.

This is the ONE extractor used everywhere: the web service, training, and
any notebook. Change settings here only, so training and prediction always
see the same numbers.
"""
from __future__ import annotations

import os
import subprocess
import tempfile

import librosa
import numpy as np

# ---- Settings (shared by training and prediction) -------------------------
SAMPLE_RATE = 16000          # every file is converted to 16 kHz mono first
SILENCE_TOP_DB = 30          # quieter than (loudest - 30 dB) counts as silence
MIN_GAP_S = 0.25             # gaps shorter than this are just between words
LONG_PAUSE_S = 1.0           # a gap at least this long is a "long pause"
PITCH_FMIN = 65.0            # Hz, lowest voice pitch tracked
PITCH_FMAX = 600.0           # Hz, highest voice pitch tracked
FRAME = 2048
HOP = 256

FEATURE_NAMES = [
    "wpm",               # words per minute over the reading time
    "pause_ratio",       # share of reading time spent in gaps >= MIN_GAP_S
    "long_pauses",       # number of gaps >= LONG_PAUSE_S
    "longest_pause",     # seconds
    "pitch_sd_st",       # pitch spread in semitones (expression)
]


def load_audio(path: str) -> np.ndarray:
    """Decode any format the browser or a phone produces (webm, mp4, mp3, wav)
    to 16 kHz mono float32 using ffmpeg."""
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        wav_path = tmp.name
    try:
        subprocess.run(
            ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", path,
             "-ac", "1", "-ar", str(SAMPLE_RATE), wav_path],
            check=True,
        )
        y, _ = librosa.load(wav_path, sr=SAMPLE_RATE, mono=True)
    finally:
        if os.path.exists(wav_path):
            os.remove(wav_path)
    return y


def pitch_spread_st(voiced_f0: np.ndarray) -> float:
    """Pitch spread in semitones, robust to octave errors."""
    f0 = voiced_f0[~np.isnan(voiced_f0)]
    if len(f0) <= 20:
        return 0.0
    st = 12 * np.log2(f0 / np.median(f0))
    return float(np.std(st[np.abs(st) <= 12]))


def extract_features(y: np.ndarray, passage_word_count: int, voiced_f0: np.ndarray | None = None) -> dict:
    """voiced_f0: pitch values already computed elsewhere (saves a second, memory-heavy pitch pass)."""
    sr = SAMPLE_RATE
    total = len(y) / sr
    if total < 3.0:
        raise ValueError("Recording is shorter than 3 seconds.")

    intervals = librosa.effects.split(y, top_db=SILENCE_TOP_DB,
                                      frame_length=FRAME, hop_length=HOP)
    if len(intervals) == 0:
        raise ValueError("No speech detected in the recording.")

    # Reading time = first speech to last speech (ignores silence before/after).
    start, end = intervals[0][0] / sr, intervals[-1][1] / sr
    reading_time = max(end - start, 1e-6)

    gaps = [(intervals[i + 1][0] - intervals[i][1]) / sr
            for i in range(len(intervals) - 1)]
    gaps = [g for g in gaps if g >= MIN_GAP_S]
    pause_time = float(sum(gaps))

    # Expression: pitch spread in semitones.
    if voiced_f0 is None:
        y_speech = y[intervals[0][0]:intervals[-1][1]]
        f0, voiced, _ = librosa.pyin(y_speech, fmin=PITCH_FMIN, fmax=PITCH_FMAX,
                                     sr=sr, frame_length=FRAME, hop_length=HOP)
        voiced_f0 = f0[voiced & ~np.isnan(f0)]
    f0 = voiced_f0[~np.isnan(voiced_f0)]
    pitch_sd = pitch_spread_st(f0)

    return {
        "wpm": round(passage_word_count / reading_time * 60, 1),
        "pause_ratio": round(pause_time / reading_time, 3),
        "long_pauses": int(sum(g >= LONG_PAUSE_S for g in gaps)),
        "longest_pause": round(max(gaps) if gaps else 0.0, 2),
        "pitch_sd_st": round(pitch_sd, 2),
        # extra info (not model inputs)
        "duration_s": round(total, 1),
        "reading_time_s": round(reading_time, 1),
        "voiced_frames": int(len(f0)),
        # long pauses as [start, end] seconds from the start of the file
        # (a list of {start, end}: Firestore can't store lists inside lists)
        "pause_segments": [{"start": round(intervals[i][1] / sr, 2),
                            "end": round(intervals[i + 1][0] / sr, 2)}
                           for i in range(len(intervals) - 1)
                           if (intervals[i + 1][0] - intervals[i][1]) / sr >= LONG_PAUSE_S],
    }


def extract_from_file(path: str, passage_word_count: int) -> dict:
    return extract_features(load_audio(path), passage_word_count)
