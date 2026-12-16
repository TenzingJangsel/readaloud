"""Word-level reading features from a speech-recognition transcript.

We know exactly what the student was supposed to read, so we line up the words
Whisper heard against the passage (like a teacher's running record):
  - accuracy and words correct per minute (WCPM)
  - skipped, substituted and extra words, repetitions
  - phrasing: do pauses fall at punctuation (good) or mid-phrase (choppy)?

Note: Whisper tends to "tidy up" speech, so it can miss some mistakes and
repetitions. Accuracy here is therefore slightly optimistic.
"""
from __future__ import annotations

import re

PHRASE_PAUSE_S = 0.30     # a gap this long between words counts as a pause
STUCK_PAUSE_S = 1.0       # a mid-phrase pause this long means the reader got stuck
_PUNCT_END = re.compile(r"[.!?;:,]+[\"'”’)]*$")


def norm(word: str) -> str:
    w = word.lower().replace("’", "'")
    w = re.sub(r"[^a-z0-9']", "", w)
    return w.replace("'", "")


def _syllables(word: str) -> int:
    groups = re.findall(r"[aeiouy]+", word)
    n = len(groups) - (1 if word.endswith("e") and len(groups) > 1 and not word.endswith("le") else 0)
    return max(1, n)


def passage_tokens(paragraphs: list[str]) -> list[dict]:
    """[{'w': 'every', 'boundary': None|'comma'|'stop'}]  boundary = punctuation after the word."""
    out = []
    for para in paragraphs:
        words = para.split()
        for i, raw in enumerate(words):
            m = _PUNCT_END.search(raw)
            boundary = None
            if m:
                boundary = "stop" if re.search(r"[.!?]", m.group(0)) else "comma"
            if i == len(words) - 1:
                boundary = "stop"
            out.append({"w": norm(raw), "boundary": boundary})
    return [t for t in out if t["w"]]


def _align(ref: list[str], hyp: list[str]):
    """Levenshtein alignment -> list of (op, ref_index|None, hyp_index|None)."""
    n, m = len(ref), len(hyp)
    d = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        d[i][0] = i
    for j in range(m + 1):
        d[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
    ops, i, j = [], n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and d[i][j] == d[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]):
            ops.append(("match" if ref[i - 1] == hyp[j - 1] else "sub", i - 1, j - 1)); i -= 1; j -= 1
        elif i > 0 and d[i][j] == d[i - 1][j] + 1:
            ops.append(("skip", i - 1, None)); i -= 1
        else:
            ops.append(("extra", None, j - 1)); j -= 1
    return ops[::-1]


def word_features(paragraphs: list[str], words: list[dict]) -> dict:
    """words: [{'word': str, 'start': float, 'end': float}] from Whisper."""
    ref_t = passage_tokens(paragraphs)
    hyp = [{"w": norm(w["word"]), "start": float(w["start"]), "end": float(w["end"])}
           for w in words if norm(w.get("word", ""))]
    if not hyp:
        raise ValueError("No words were recognised.")
    ops = _align([t["w"] for t in ref_t], [h["w"] for h in hyp])

    correct = sum(op == "match" for op, _, _ in ops)
    subs = sum(op == "sub" for op, _, _ in ops)
    skips = sum(op == "skip" for op, _, _ in ops)
    extras = [hj for op, _, hj in ops if op == "extra"]
    # A repetition = an extra word that repeats a neighbouring spoken word.
    reps = sum(1 for j in extras
               if (j > 0 and hyp[j]["w"] == hyp[j - 1]["w"]) or (j + 1 < len(hyp) and hyp[j]["w"] == hyp[j + 1]["w"]))

    # Pauses between consecutive spoken words, judged by where they fall and what follows:
    #   at punctuation              -> natural
    #   mid-phrase, then trouble    -> STUCK: long (>= STUCK_PAUSE_S), or the next word is
    #                                  misread / repeated / extra, or a long hard word
    #   mid-phrase, short, then OK  -> CHOPPY phrasing
    ref_of_hyp = {hj: ri for op, ri, hj in ops if op in ("match", "sub")}
    trouble = {hj for op, _, hj in ops if op in ("sub", "extra") and hj is not None}
    at_punct = choppy = run_ons = 0
    stuck_words = []
    for j in range(len(hyp) - 1):
        gap = hyp[j + 1]["start"] - hyp[j]["end"]
        ri = ref_of_hyp.get(j)
        boundary = ref_t[ri]["boundary"] if ri is not None else None
        if gap >= PHRASE_PAUSE_S:
            if boundary:
                at_punct += 1
                continue
            nxt = j + 1
            next_ref = ref_of_hyp.get(nxt)
            hard = next_ref is not None and _syllables(ref_t[next_ref]["w"]) >= 3
            if gap >= STUCK_PAUSE_S or nxt in trouble or hard:
                stuck_words.append(ref_t[next_ref]["w"] if next_ref is not None else hyp[nxt]["w"])
            else:
                choppy += 1
        elif boundary == "stop" and gap < 0.08:
            run_ons += 1          # ran straight through a full stop
    mid_phrase = choppy + len(stuck_words)
    pauses = at_punct + choppy      # phrasing judged on pauses that aren't "stuck"
    span = max(hyp[-1]["end"] - hyp[0]["start"], 1e-6)

    return {
        "accuracy": round(correct / len(ref_t), 3),
        "wcpm": round(correct / span * 60, 1),
        "words_correct": correct,
        "words_total": len(ref_t),
        "substituted": subs,
        "skipped": skips,
        "extra_words": len(extras),
        "repetitions": reps,
        "phrasing": round(at_punct / pauses, 2) if pauses else 1.0,   # share of (non-stuck) pauses at punctuation
        "choppy_pauses": choppy,
        "stuck_pauses": len(stuck_words),
        "stuck_words": stuck_words[:15],
        "mid_phrase_pauses": mid_phrase,
        "run_on_stops": run_ons,
        # for the teacher's view: which passage words were missed or misread
        "misread": [{"i": ri, "said": hyp[hj]["w"] if hj is not None else ""}
                    for op, ri, hj in ops if op in ("sub", "skip")][:40],
    }
