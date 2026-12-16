---
title: Read-Aloud Assessment API
sdk: docker
app_port: 7860
---

# Analysis service

Takes a recording, returns reading features and a result (`ok`, `listen` or `unsure`).

- `GET /passages` lists the passages and their word counts (edit `passages.json`).
- `POST /analyze-recording {recording_id}` analyses a saved recording and writes the result to Firestore.
- `POST /analyze` takes the form fields `audio` and `passage_id`. It is for demo mode, and teachers only when live.
- `thresholds.json` holds the starting rules. Replace them with a trained model via `training/train.py`.

Environment variables:
- `FIREBASE_SERVICE_ACCOUNT`: the full JSON of a Firebase service-account key. It lets the server save results to the
  teacher-only `analysis` collection, which is needed for results to stay hidden from students.
- `GROQ_API_KEY`: optional. Turns on word accuracy through Groq Whisper. `GROQ_MODEL` defaults to `whisper-large-v3-turbo`.
- `FIREBASE_PROJECT_ID`: when set, only signed-in users of that Firebase project can call `/analyze`.
- `ALLOWED_ORIGINS`: your website address, e.g. `https://your-project.web.app`. The default `*` allows any site.

Run locally: `pip install -r requirements.txt` then `uvicorn app.main:app --port 8000`. ffmpeg must be installed.
Tests: `python -m pytest tests`. Set `RECORDINGS_DIR` to a folder of mp3s to test on real audio too.
