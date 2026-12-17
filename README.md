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

## What's in this version

- **Instant results.** Analysis starts as soon as a student presses Submit, and the result (level, numbers, tips)
  appears on screen, marked "Not yet checked by your teacher". When a teacher approves, the student sees the
  teacher's comment and "✓ Checked by your teacher". Readings left unanalysed (page closed, server asleep) are
  picked up automatically the next time the student opens My results or a teacher opens the class.
  The level (1–5) is set by the assessment; teachers can add a comment but not change the level
  (the Firestore rules enforce this).
- **Students get a "My results" tab**: overall progress combined across all checked readings (weekly-averaged
  charts of level, pace and accuracy, and change since the first week), averages, every reading with its level and
  comment, and playback. Teachers see the same overall progress for each student in the grading panel.
- **Unlimited readings**: students can record as many as they like. They can delete their own until a teacher approves;
  teachers can delete any.
- **Word accuracy (optional, Groq Whisper)** lines up what was said against the passage to give
  accuracy, words correct per minute, misread words and phrasing. It also tells apart *getting stuck*
  (a long pause, or one before a misread or hard word) from *choppy phrasing* (short pauses mid-phrase).
- **Sign in with Google (@academy.bt only)**, next to the ID login. Students (email ending in a year, e.g.
  `tenzing.jangseld2023@academy.bt`) are recognised automatically and enter their class once. Teachers must be on the
  teacher list: `python scripts/add_teachers.py key.json name.surname@academy.bt`.
- **Separate analysis pages**: students have a **My progress** tab; teachers have an **Analysis** page with the whole
  class (level distribution, weekly class average, per-student progress).
- **Student photos** for teachers while grading (`scripts/upload_photos.py`). This is off until you upload photos; without them the app shows initials.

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
     Do this again whenever this file changes, including for this version.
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
   - Fill in a CSV like `scripts/accounts.example.csv`. In Numbers use File → Export To → CSV.
   - Download a key from Firebase → Project settings → Service accounts → Generate new private key. Keep it secret and never upload it.
   - Run `pip install firebase-admin pillow && python scripts/create_accounts.py accounts.csv key.json`.
6. **Let the server save results** (needed for live results). In Render, go to the API service → Environment and add:
   - `FIREBASE_SERVICE_ACCOUNT` = the **entire contents** of `key.json`. Open it in a text editor, copy everything and paste.
   - `GROQ_API_KEY` = your Groq key from console.groq.com (optional; turns on word accuracy). Student audio is then sent
     to Groq for transcription, so mention it in the consent form.
7. **Google sign-in:** In Firebase → Authentication → **Sign-in method**, turn on **Google**. Under **Settings → Authorized domains**,
   add your website's address (e.g. `dgi-readaloud.onrender.com`). Then add teachers:
   `python scripts/add_teachers.py key.json dema.choden@academy.bt "pema.wangmo@academy.bt=Ms. Pema"`.
8. **Demo data (optional):** `python scripts/seed_demo_data.py key.json` adds a fake class **DEMO** (6 students,
   8 weeks of readings) so you can see the progress charts. Sign in as `DEMO-01` / `demo1234`. Remove it all with
   `python scripts/seed_demo_data.py key.json --remove`.
9. **Photos (later, optional):** Put photos in a folder named by student ID (`DGI-2026-0147.jpg` …), then run
   `python scripts/upload_photos.py photos key.json`. Links to Google Sites images will **not** work: Google blocks
   them from showing on other websites.
10. **Consent:** Get school and parent permission before recording students, and decide how long recordings are kept.

The free service sleeps after 15 minutes without use, so the first analysis after a break takes about a minute.
It analyses one recording at a time, so if a whole class submits together, students may wait a little longer.


## 3. The 1–5 model (v4 pipeline)

The level (1 Needs Support, 2 Developing, 3 Average, 4 Good, 5 Fluent) comes from the v4 pipeline: an **ExtraTrees**
model on **WPM, accuracy, pause placement and log pitch variance**, followed by v4's **rubric guard**. The guard raises
accurate, well-paused readers to at least 4 (or 5), and the teacher panel says when it did.

- The features are computed exactly as in v4 `audio_features.py` (`service/app/features_v3.py`, checked to give identical numbers).
  Whisper gets the same name prompt ("Pema, Paro, grandfather, monastery, prayer flags."), set per passage in `passages.json` (`asr_prompt`).
  The transcript comes from Groq Whisper instead of local `tiny.en`, which doesn't fit in the free server.
- Data: `training/data/fluency_dataset_v4.csv` (38 real + 200 synthetic). Retrain with `python training/train.py`, then commit
  `service/models/model.joblib`.
- `train.py` compares the same 4 model types as v4, but picks the winner on **held-out real recordings**. ExtraTrees:
  **84% exact, 100% within one tier**. v4's own script reports 95.8% because its test set includes synthetic rows,
  which are generated from the real ones. The real labels are mostly built from the same four features plus the
  original teacher score, so even 84% mainly shows the model re-learning that formula.
- Teachers approve the model's level rather than set their own, so approvals don't create new training labels.
  To improve the model, score some recordings independently, add a `teacher_level` column to a dashboard CSV export,
  and run `python training/train.py --teacher that_folder`.

## What was tested

- **Service:** Unit tests. Word alignment on simulated readers, and on the 9 real recordings using a local Whisper model.
- **Live mode, against the Firebase emulators, with a stand-in for Groq, in Chromium with a simulated microphone:**
  - A student records and sees their own result straight away, but can't read other students' results or approve themselves.
  - The server analyses and saves to the teacher-only collection.
  - The teacher sees the photo, accuracy, misread words and the stuck/phrasing split, and releases Reading 1 and Reading 2.
  - The student then sees the levels, comments, averages, trend chart and their own audio.
  - Photo upload works, and a broken photo link falls back to initials.
  - The page fits a phone screen.
- **Demo mode:** The full record → approve → results flow.
- **5-tier model:** Feature code checked to give identical numbers to v3 `audio_features.py`; full record → tier → release → student view flow tested against the emulators.
- **Not tested here:** Your real Firebase project, real Groq (only a stand-in with the same response format), and the Docker build.

## Known limits

- Whisper "tidies up" speech, so it can miss some misreadings and repetitions, and it can mishear accented words as errors.
  Treat accuracy as a guide and listen before deciding.

- Each recording must fit in one database document (about 0.9 MB). Browser recordings are about 0.25 MB per minute. Larger uploads are shrunk by the service automatically.

- Pace assumes the student reads the whole passage. A recording much shorter than expected is marked "Unsure".
