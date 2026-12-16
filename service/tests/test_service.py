"""Run: python -m pytest tests  (from the service folder).
Set RECORDINGS_DIR to a folder of real recordings to also test on those."""
import glob
import os
import subprocess

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.extract import SAMPLE_RATE, extract_features
from app.main import app
from app.scoring import score

client = TestClient(app)


def synth_reading(pauses_s, monotone=False):
    """Fake 'speech': voiced bursts with gliding pitch, separated by silences."""
    sr = SAMPLE_RATE
    parts = []
    rng = np.random.default_rng(0)
    for i, gap in enumerate(pauses_s + [0]):
        t = np.arange(int(sr * 1.6)) / sr
        base = 180 if monotone else 180 * 2 ** (rng.uniform(-4, 4) / 12)
        glide = 0 if monotone else rng.uniform(-3, 3)
        f = base * 2 ** (glide * t / 1.6 / 12)
        phase = 2 * np.pi * np.cumsum(f) / sr
        burst = 0.3 * (np.sin(phase) + 0.4 * np.sin(2 * phase))
        burst *= np.hanning(len(burst)) ** 0.2
        parts += [burst, np.zeros(int(sr * gap))]
    return np.concatenate(parts).astype(np.float32)


def test_long_pauses_counted():
    y = synth_reading([0.4, 1.5, 0.4, 2.0, 0.4])
    f = extract_features(y, 30)
    assert f["long_pauses"] == 2
    assert 1.8 <= f["longest_pause"] <= 2.2


def test_monotone_has_low_pitch_spread():
    flat = extract_features(synth_reading([0.4] * 8, monotone=True), 40)
    lively = extract_features(synth_reading([0.4] * 8), 40)
    assert flat["pitch_sd_st"] < 0.5 < lively["pitch_sd_st"]
    assert score(flat)["status"] in ("listen", "unsure")


def test_api_passages_and_bad_input():
    p = client.get("/passages").json()
    assert p[0]["id"] == "mountain-path" and p[0]["word_count"] == 121
    r = client.post("/analyze", data={"passage_id": "nope"},
                    files={"audio": ("a.wav", b"123", "audio/wav")})
    assert r.status_code == 400
    r = client.post("/analyze", data={"passage_id": "mountain-path"},
                    files={"audio": ("a.wav", b"not audio", "audio/wav")})
    assert r.status_code == 422


REC = os.environ.get("RECORDINGS_DIR")


@pytest.mark.skipif(not REC, reason="set RECORDINGS_DIR to test real recordings")
def test_real_recordings_via_api_including_webm(tmp_path):
    files = sorted(glob.glob(os.path.join(REC, "*.mp3")))[:2]
    for f in files:
        # Browsers send webm/opus: convert to make sure that path works too.
        webm = tmp_path / (os.path.basename(f) + ".webm")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f, "-c:a", "libopus", str(webm)], check=True)
        for path in (f, str(webm)):
            with open(path, "rb") as fh:
                r = client.post("/analyze", data={"passage_id": "mountain-path"},
                                files={"audio": (os.path.basename(path), fh.read())})
            assert r.status_code == 200, r.text
            body = r.json()
            assert 80 < body["features"]["wpm"] < 200
            assert body["result"]["status"] in ("ok", "listen", "unsure")


def test_full_analysis_gives_tier(tmp_path, monkeypatch):
    """Whole pipeline with a stand-in transcript: features -> 5-tier model -> result."""
    import json
    import soundfile as sf
    from app import main as m, transcribe
    passage = m.PASSAGE_BY_ID["mountain-path"]
    words, t = [], 0.3
    for w in " ".join(passage["paragraphs"]).split():
        words.append({"word": w, "start": t, "end": t + 0.3}); t += 0.38
    monkeypatch.setattr(transcribe, "enabled", lambda: True)
    prompts = []
    monkeypatch.setattr(transcribe, "transcribe_words", lambda path, prompt=None: prompts.append(prompt) or words)
    wav = tmp_path / "r.wav"
    sf.write(wav, synth_reading([0.3] * 30), SAMPLE_RATE)
    out = m._analyze_path(str(wav), passage)
    mi = out["features"]["model_inputs"]
    assert set(["wpm", "accuracy", "pause_placement", "pitch_variance", "log_pitch_variance"]) <= set(mi)
    assert prompts == ["Pema, Paro, grandfather, monastery, prayer flags."]
    assert mi["accuracy"] == 100.0
    r = out["result"]
    assert r["tier"] in (1, 2, 3, 4, 5) and r["tier_name"]
    assert r["status"] in ("ok", "listen", "unsure")
    json.dumps(out)   # must be storable


def test_trimmed_analysis_uses_only_the_selection(tmp_path):
    import soundfile as sf
    from app import main as m
    passage = m.PASSAGE_BY_ID["mountain-path"]
    y = synth_reading([0.4, 1.5, 0.4, 2.0, 0.4, 0.4, 0.4])
    # 4 s of silence + a cough-like burst before the reading, 3 s of silence after
    rng = np.random.default_rng(1)
    pre = np.concatenate([np.zeros(SAMPLE_RATE * 2), 0.3 * rng.standard_normal(SAMPLE_RATE // 2), np.zeros(SAMPLE_RATE * 2)])
    full = np.concatenate([pre, y, np.zeros(SAMPLE_RATE * 3)]).astype(np.float32)
    wav = tmp_path / "r.wav"; sf.write(wav, full, SAMPLE_RATE)
    start = len(pre) / SAMPLE_RATE - 0.2
    whole = m._analyze_path(str(wav), passage)["features"]
    cut = m._analyze_path(str(wav), passage, (start, start + len(y) / SAMPLE_RATE + 0.4))["features"]
    assert cut["duration_s"] < whole["duration_s"] - 5
    assert cut["long_pauses"] == 2
    assert all(p["start"] >= start for p in cut["pause_segments"])      # times shifted back to the original
    assert cut["trim"]["start"] == start
    import pytest
    with pytest.raises(ValueError):
        m._analyze_path(str(wav), passage, (1.0, 2.0))
