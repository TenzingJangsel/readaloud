// ---- Settings you edit -------------------------------------------------------
export const CONFIG = {
  SCHOOL_NAME: "Druk Gyalpo's Institute",

  // Where the Python analysis service runs (no trailing slash).
  // Local: "http://localhost:8000". Hosted: e.g. "https://<you>-readaloud.hf.space"
  API_URL: "https://dgi-readaloud-api.onrender.com",

  // Paste your Firebase web config here to go live.
  // Leave as null to run in DEMO MODE (data stays in this browser only).
  FIREBASE: {
    apiKey: "AIzaSyDosb-JIydFt5fFoKskemPA4BJeMZxvp7E",
    authDomain: "dgi-readaloud.firebaseapp.com",
    projectId: "dgi-readaloud",
    storageBucket: "dgi-readaloud.firebasestorage.app",
    messagingSenderId: "856424030305",
    appId: "1:856424030305:web:f8953d75b6a477a2928a20",
  },
  // FIREBASE: {
  //   apiKey: "...", authDomain: "...", projectId: "...",
  //   storageBucket: "...", appId: "..."
  // },
  EMULATORS: false,           // true only when testing with the Firebase emulators

  // Student/staff IDs are turned into sign-in emails like dgi-2026-0147@<this>.
  // Must match scripts/create_accounts.py.
  ID_EMAIL_DOMAIN: "readaloud.dgi.local",

  // "Sign in with Google" only accepts accounts on this domain.
  // Students: an email ending in a 4-digit year (tenzing.jangseld2023@academy.bt) is a student.
  // Teachers: must be added by the admin with scripts/add_teachers.py.
  GOOGLE_DOMAIN: "academy.bt",

  CURRENT_PASSAGE_ID: "mountain-path",
  MAX_RECORD_SECONDS: 180,    // recording stops automatically after this
};
