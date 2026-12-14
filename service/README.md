---
title: Read-Aloud Assessment API
sdk: docker
app_port: 7860
---

# Analysis service

Takes a recording, returns reading features and a result (`ok`, `listen` or `unsure`).

- `GET /passages` lists the passages and their word counts (edit `passages.json`).
- `POST /analyze` takes the form fields `audio` (any audio file) and `passage_id`.
- `thresholds.json` holds the starting rules. Replace them with a trained model via `training/train.py`.

Environment variables:
- `FIREBASE_PROJECT_ID`: when set, only signed-in users of that Firebase project can call `/analyze`.
- `ALLOWED_ORIGINS`: your website address, e.g. `https://your-project.web.app`. The default `*` allows any site.

Run locally: `pip install -r requirements.txt` then `uvicorn app.main:app --port 8000`. ffmpeg must be installed.
Tests: `python -m pytest tests`. Set `RECORDINGS_DIR` to a folder of mp3s to test on real audio too.
