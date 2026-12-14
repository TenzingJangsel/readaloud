# Read-Aloud Assessment

Students sign in with their school ID, read the weekly passage aloud twice, and the
recording is analysed for pace, pauses and expression. Teachers see who is worth a
listen, play the recording with long pauses marked, and record their own judgement,
which becomes training data for a better model.

```
web/        the website (plain HTML/CSS/JS). Firebase for sign-in and data (audio is kept in Firestore)
service/    Python analysis service (FastAPI + librosa), runs in Docker
training/   train.py: learns from teacher-checked recordings
firebase/   security rules for Firestore
scripts/    create_accounts.py: makes student/teacher logins from a CSV
```

## 1. Try it on your laptop (demo mode, about 5 minutes)

Needs Python 3.11+ and ffmpeg (`brew install ffmpeg` / `winget install ffmpeg`).

```bash
cd service
pip install -r requirements.txt
uvicorn app.main:app --port 8000
```
In a second terminal:
```bash
cd web
python -m http.server 8080
```
Open http://localhost:8080. In demo mode data stays in that browser only.
Demo logins: students `DGI-2026-0147` … `DGI-2026-0174`, teacher `T-001`, password `demo`.

## 2. Go live

**Manual steps, done once.** Everything below is free and needs no card.

1. **Firebase** (console.firebase.google.com, project `dgi-readaloud`):
   - Authentication with Email/Password turned on.
   - A Firestore database (asia-south1).
   - The web config is already in `web/config.js`.
   - In **Firestore → Rules**, replace everything with the contents of `firebase/firestore.rules` and click **Publish**.
2. **GitHub:** Create a repository and upload the contents of this folder. `.gitignore` keeps keys out.
3. **Render, analysis service** (render.com → New → Web Service → your repo):
   - Root Directory: `service`
   - Language: Docker
   - Instance type: **Free**
   - Environment variables: `FIREBASE_PROJECT_ID=dgi-readaloud` and `ALLOWED_ORIGINS=*`. Narrow `ALLOWED_ORIGINS` to the website address after step 4.
   - Copy its URL (`https://….onrender.com`) into `web/config.js` → `API_URL` and commit.
4. **Render, website** (New → Static Site → same repo):
   - Root Directory: `web`
   - Build Command: leave empty
   - Publish Directory: `.`
   - It redeploys whenever you commit.
5. **Accounts:**
   - Fill in a CSV like `scripts/accounts.example.csv`.
   - Download a key from Firebase → Project settings → Service accounts → Generate new private key. Keep it secret and never upload it.
   - Run `pip install firebase-admin && python scripts/create_accounts.py accounts.csv key.json`.
6. **Consent:** Get school and parent permission before recording students, and decide how long recordings are kept.

The free service sleeps after 15 minutes without use, so the first analysis after a break takes about a minute.
It analyses one recording at a time, so if a whole class submits together, students may wait a little longer.


## 3. The pilot: from rules to a trained model

Until teachers have checked enough recordings, results come from simple starting rules in
`service/thresholds.json`. On your first 9 recordings they agreed with the teachers 5 times out of 9.

1. Students record. Each teacher listens and answers "does this student need reading support?" in the dashboard.
2. Click **Download CSV** for each class and put the files in one folder.
3. Run `python training/train.py that_folder`. It shows how often the rules and the model agree with teachers, using leave-one-student-out testing.
4. If the model does better, it is saved to `service/models/model.joblib`. Redeploy the service to use it. If it does worse, it is not saved.

Tip: ask two teachers to check the same recordings and compare their answers. If they often disagree,
the model can't do better than that.

## What was tested

- **Service:** Unit tests, plus all 9 real recordings as mp3 and as browser-style webm.
- **Website, in demo mode in Chromium with a simulated microphone:**
  - Sign-in, two readings with the break, the live waveform and saving.
  - Teacher upload of a file, the dashboard tabs, the waveform with pauses and playback.
  - Saving a teacher check, the CSV export and phone width.
  - No console errors.
- **Training script:** Run on the 9 labelled recordings.
- **Firebase mode, against the local Firebase emulators:**
  - Sign-in, saving and playback, and upload with automatic shrinking.
  - The security rules: students can't read others' recordings or label themselves, and teachers can't change the analysis numbers.
  - `create_accounts.py`.
- **Not tested yet:** Your real Firebase project and the Docker build. Try 2–3 accounts before the pilot.

## Known limits

- Each recording must fit in one database document (about 0.9 MB). Browser recordings are about 0.25 MB per minute. Larger uploads are shrunk by the service automatically.

- Pace assumes the student reads the whole passage. A recording much shorter than expected is marked "Unsure".
- Students' browsers send the analysis result along with the recording. That is fine for a school pilot. A stricter version would have the service write results itself.
