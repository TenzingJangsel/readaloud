"""Fill the app with a FAKE class, to show what the progress charts look like over time.

Creates class "DEMO" with 6 made-up students (DEMO-01 ... DEMO-06), each with
1-3 readings a week for the last 8 weeks: analysed, mostly approved, with
levels that change over time (most improve, one dips, one stays flat).
There is no audio, so "Play" shows "Audio not available".

  pip install firebase-admin
  python scripts/seed_demo_data.py key.json            # add the demo class
  python scripts/seed_demo_data.py key.json --remove   # delete all of it again

Sign in as a demo student: ID DEMO-01, password demo1234.
Teachers: pick class DEMO on the Grading or Analysis page.
Everything it creates is marked demo: true and is removed by --remove.
"""
import datetime as dt
import random
import sys

import firebase_admin
from firebase_admin import auth, credentials, firestore
from google.cloud.firestore_v1.base_query import FieldFilter

ID_EMAIL_DOMAIN = "readaloud.dgi.local"   # must match web/config.js
CLASS = "DEMO"
PASSWORD = "demo1234"
WEEKS = 8
NAMES = {1: "Needs Support", 2: "Developing", 3: "Average", 4: "Good", 5: "Fluent"}
# (start level, change per week, wobble) for each student: different stories
STORIES = [(1.6, 0.35, 0.4), (2.2, 0.25, 0.5), (3.0, 0.15, 0.4), (3.6, 0.10, 0.3), (2.0, 0.0, 0.3), (4.0, -0.15, 0.3)]
NOTES = {1: "Let's practise the long words together before you read.", 2: "Keep going. Read in phrases, not word by word.",
         3: "Good steady reading. Add more expression in the dialogue.", 4: "Clear and smooth. Watch the pauses at commas.",
         5: "Excellent fluency and expression!"}


def iso_week(d: dt.date) -> str:
    y, w, _ = d.isocalendar()
    return f"{y}-W{w:02d}"


def features_for(level: float, rng: random.Random) -> dict:
    """Plausible numbers for a reading at this level (made up, for display only)."""
    l = max(1.0, min(5.0, level))
    acc = min(1.0, 0.80 + 0.04 * l + rng.uniform(-0.02, 0.02))
    wcpm = 55 + 22 * l + rng.uniform(-8, 8)
    long_p = max(0, round(9 - 1.8 * l + rng.uniform(-1, 1)))
    stuck = max(0, round(6 - 1.3 * l + rng.uniform(-1, 1)))
    pitch_sd = 1.2 + 0.35 * l + rng.uniform(-0.15, 0.15)
    return {
        "wpm": round(wcpm / acc, 1), "wcpm": round(wcpm, 1), "accuracy": round(acc, 3),
        "words_correct": round(121 * acc), "words_total": 121, "long_pauses": long_p, "stuck_pauses": stuck,
        "stuck_words": ["monastery", "fluttering", "grandfather"][: min(3, stuck)],
        "phrasing": round(min(1.0, 0.45 + 0.1 * l), 2), "choppy_pauses": max(0, round(8 - 1.5 * l)),
        "pause_ratio": round(0.38 - 0.04 * l, 3), "longest_pause": round(2.6 - 0.35 * l, 2),
        "pitch_sd_st": round(pitch_sd, 2), "duration_s": round(121 / (wcpm / acc) * 60 + 3, 1),
        "skipped": max(0, round(6 - l)), "substituted": max(0, round(7 - 1.2 * l)), "repetitions": max(0, round(4 - l)),
        "pause_segments": [], "misread": [], "voiced_frames": 3000,
        "model_inputs": {"wpm": round(wcpm / acc, 1), "accuracy": round(acc * 100, 1),
                         "pause_placement": round(min(100, 40 + 12 * l), 1), "pitch_variance": round(250 + 120 * l, 1),
                         "correct_pauses": round(4 + 2 * l), "hesitation_pauses": max(0, round(10 - 2 * l))},
    }


def seed(db):
    rng = random.Random(7)
    today = dt.date.today()
    made = 0
    for i, (start, slope, wobble) in enumerate(STORIES, 1):
        sid = f"DEMO-{i:02d}"
        email = f"{sid.lower()}@{ID_EMAIL_DOMAIN}"
        try:
            user = auth.get_user_by_email(email)
        except auth.UserNotFoundError:
            user = auth.create_user(email=email, password=PASSWORD)
        claims = {"role": "student", "name": f"Demo student {i}", "studentId": sid, "className": CLASS, "roll": f"{i:02d}"}
        auth.set_custom_user_claims(user.uid, claims)
        db.collection("users").document(user.uid).set({**claims, "photoUrl": "", "demo": True})

        for wk in range(WEEKS):
            day = today - dt.timedelta(weeks=WEEKS - 1 - wk)
            week = iso_week(day)
            for rn in range(1, rng.randint(1, 3) + 1):
                level = start + slope * wk + rng.uniform(-wobble, wobble)
                tier = int(max(1, min(5, round(level))))
                f = features_for(level, rng)
                created = dt.datetime.combine(day, dt.time(9 + rn, rng.randint(0, 59)), dt.timezone.utc)
                ref = db.collection("recordings").document()
                pending = wk == WEEKS - 1 and rn == 1 and i % 2 == 0     # a few still waiting for the teacher
                probs = {str(t): round(0.7 if t == tier else 0.3 / 4, 2) for t in range(1, 6)}
                result = {"status": "listen" if tier <= 2 else "ok", "tier": tier, "tier_name": NAMES[tier], "probs": probs,
                          "tips": [] if tier >= 4 else ["build reading speed", "reduce mid-sentence hesitations"],
                          "concerns": [], "quality": [], "source": "demo"}
                review = None if pending else {
                    "level": tier, "note": NOTES[tier], "approvedBy": "demo", "approvedAt": int(created.timestamp() * 1000) + 86400000,
                    "numbers": {k: f[k] for k in ("wcpm", "wpm", "accuracy", "long_pauses", "stuck_pauses", "phrasing",
                                                  "pitch_sd_st", "stuck_words")} | {"pause_placement": f["model_inputs"]["pause_placement"]}}
                ref.set({"uid": user.uid, "studentId": sid, "className": CLASS, "roll": f"{i:02d}", "passageId": "mountain-path",
                         "week": week, "readNumber": rn, "audioPath": ref.id, "ext": "webm", "createdAt": created,
                         "uploadedBy": "demo", "analysisStatus": "done", "review": review, "trimStart": None, "trimEnd": None,
                         "retakes": 0, "demo": True})
                db.collection("analysis").document(ref.id).set({
                    "uid": user.uid, "studentId": sid, "className": CLASS, "passageId": "mountain-path", "week": week,
                    "readNumber": rn, "features": f, "result": result, "analyzedAt": created, "demo": True})
                made += 1
    print(f"Added class {CLASS}: {len(STORIES)} students, {made} readings over {WEEKS} weeks.")
    print(f"Student sign-in: DEMO-01 … DEMO-0{len(STORIES)}, password {PASSWORD}. Teachers: choose class {CLASS}.")


def remove(db):
    n = 0
    for col in ("recordings", "analysis", "users"):
        for doc in db.collection(col).where(filter=FieldFilter("demo", "==", True)).stream():
            doc.reference.delete(); n += 1
    for i in range(1, len(STORIES) + 1):
        try:
            auth.delete_user(auth.get_user_by_email(f"demo-{i:02d}@{ID_EMAIL_DOMAIN}").uid); n += 1
        except auth.UserNotFoundError:
            pass
    print(f"Removed {n} demo items.")


def main(key, args):
    firebase_admin.initialize_app(credentials.Certificate(key))
    db = firestore.client()
    remove(db) if "--remove" in args else seed(db)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2:])
