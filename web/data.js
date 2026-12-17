// Data layer: one interface, two backends.
//   - Firebase (Auth + Firestore; audio is kept in Firestore) when CONFIG.FIREBASE is set
//   - Demo mode (this browser only) when it is null
import { CONFIG } from "./config.js";

export function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

// Student Google accounts end in a 4-digit year: tenzing.jangseld2023@academy.bt
export const STUDENT_EMAIL = /\d{4}$/;

export function idToEmail(id) {
  return `${id.trim().toLowerCase()}@${CONFIG.ID_EMAIL_DOMAIN}`;
}

// Firestore documents max out at 1 MiB; leave room for the other fields.
export const MAX_AUDIO_BYTES = 950_000;

// Retry only errors marked retryable (server asleep or busy): about 2 minutes in total.
const retryable = (msg) => Object.assign(new Error(msg), { retry: true });
async function withRetries(fn, waits = [8000, 15000, 25000, 40000]) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (!e.retry || i >= waits.length) throw e;
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}

export async function createStore() {
  return CONFIG.FIREBASE ? firebaseStore(CONFIG.FIREBASE) : demoStore();
}

// ---------------------------------------------------------------------------
// Firebase
// ---------------------------------------------------------------------------
async function firebaseStore(fbConfig) {
  const v = "10.12.2";
  const base = `https://www.gstatic.com/firebasejs/${v}`;
  const { initializeApp } = await import(`${base}/firebase-app.js`);
  const A = await import(`${base}/firebase-auth.js`);
  const F = await import(`${base}/firebase-firestore.js`);

  const app = initializeApp(fbConfig);
  const auth = A.getAuth(app);
  const db = F.getFirestore(app);
  if (CONFIG.EMULATORS) {               // local testing with the Firebase emulators
    A.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    F.connectFirestoreEmulator(db, "127.0.0.1", 8081);
  }

  async function profile(user) {
    if (!user) return null;
    const { claims } = await user.getIdTokenResult(true);
    if (claims.role) {   // ID + password accounts made by create_accounts.py
      return { uid: user.uid, role: claims.role, studentId: claims.studentId || "",
               className: claims.className || "", roll: claims.roll || "", name: claims.name || "" };
    }
    // Google accounts: only the school's domain.
    const email = (user.email || "").toLowerCase();
    const domain = CONFIG.GOOGLE_DOMAIN.toLowerCase();
    if (!email.endsWith(`@${domain}`) || !user.emailVerified) {
      await A.signOut(auth);
      throw new Error(`Please use your @${domain} Google account.`);
    }
    const local = email.split("@")[0];
    const teacher = await F.getDoc(F.doc(db, "teachers", email));
    if (teacher.exists()) {
      return { uid: user.uid, role: "teacher", name: teacher.data().name || user.displayName || local, email };
    }
    if (STUDENT_EMAIL.test(local)) {
      const u = await F.getDoc(F.doc(db, "users", user.uid));
      if (u.exists()) {
        const d = u.data();
        return { uid: user.uid, role: "student", studentId: d.studentId, className: d.className, roll: d.roll || "", name: d.name || "", email };
      }
      return { uid: user.uid, role: "student", needsSetup: true, studentId: local, name: user.displayName || "", email };
    }
    await A.signOut(auth);
    throw new Error("This academy account isn't on the teacher list yet. Ask the admin to add it.");
  }

  const recs = F.collection(db, "recordings");
  const photoCache = new Map();
  const snapToList = (snap) => snap.docs.map((d) => {
    const x = d.data();
    return { id: d.id, ...x, createdAt: x.createdAt?.toMillis?.() ?? Date.now() };
  });
  // Recordings with their analysis attached as rec.analysis (null until the server has run).
  const withAnalysis = async (recQuery, anQuery) => {
    const [rs, an] = await Promise.all([F.getDocs(recQuery), F.getDocs(anQuery)]);
    const byId = new Map(an.docs.map((d) => [d.id, d.data()]));
    return snapToList(rs).map((r) => ({ ...r, analysis: byId.get(r.id) || null })).sort((a, b) => a.createdAt - b.createdAt);
  };

  return {
    mode: "firebase",
    onUser(cb) {
      return A.onAuthStateChanged(auth, async (u) => {
        try { cb(await profile(u)); } catch (e) { cb(null, e); }
      });
    },
    async signIn(id, password) {
      try {
        const cred = await A.signInWithEmailAndPassword(auth, idToEmail(id), password);
        return await profile(cred.user);
      } catch (e) {
        if (String(e.code).includes("invalid") || String(e.code).includes("wrong") || String(e.code).includes("not-found"))
          throw new Error("That ID and password don't match.");
        throw e;
      }
    },
    signOut: () => A.signOut(auth),
    async signInWithGoogle() {
      const provider = new A.GoogleAuthProvider();
      provider.setCustomParameters({ hd: CONFIG.GOOGLE_DOMAIN, prompt: "select_account" });
      try {
        const cred = await A.signInWithPopup(auth, provider);
        return await profile(cred.user);
      } catch (e) {
        if (e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request") throw new Error("Sign-in was cancelled.");
        if (e.code === "auth/popup-blocked") throw new Error("Your browser blocked the sign-in window. Allow pop-ups for this site and try again.");
        if (e.code === "auth/unauthorized-domain") throw new Error("This website isn't allowed for Google sign-in yet (admin: add it under Firebase → Authentication → Settings → Authorized domains).");
        if (e.code === "auth/operation-not-allowed") throw new Error("Google sign-in isn't turned on yet (admin: Firebase → Authentication → Sign-in method → Google).");
        throw e;
      }
    },
    // First Google sign-in for a student: save class and roll once.
    async completeSetup({ className, roll }) {
      const user = auth.currentUser;
      const email = user.email.toLowerCase();
      await F.setDoc(F.doc(db, "users", user.uid), {
        role: "student", studentId: email.split("@")[0], className, roll, name: user.displayName || "", email, photoUrl: "",
      });
      return profile(user);
    },
    getToken: () => auth.currentUser?.getIdToken() ?? null,

    // Audio is stored in the database (free plan, no Storage bucket):
    //   audio/{id}       the bytes (owner + teachers can read)
    //   recordings/{id}  metadata + the teacher's released review (owner + teachers)
    //   analysis/{id}    the tool's results, written by the server (teachers only)
    async addRecording({ blob, ext, owner, passageId, week, readNumber, trimStart = null, trimEnd = null, retakes = 0 }) {
      if (blob.size > MAX_AUDIO_BYTES) throw new Error("Recording is too large to save (over about 0.9 MB).");
      const ref = F.doc(recs);
      const bytes = F.Bytes.fromUint8Array(new Uint8Array(await blob.arrayBuffer()));
      const batch = F.writeBatch(db);
      batch.set(F.doc(db, "audio", ref.id), {
        uid: owner.uid || null, className: owner.className, contentType: blob.type || `audio/${ext}`, data: bytes,
      });
      batch.set(ref, {
        uid: owner.uid || null, studentId: owner.studentId, className: owner.className,
        roll: owner.roll || "", passageId, week, readNumber, audioPath: ref.id, ext,
        createdAt: F.serverTimestamp(), uploadedBy: auth.currentUser.uid,
        analysisStatus: "pending", review: null, trimStart, trimEnd, retakes,
      });
      await batch.commit();
      return ref.id;
    },
    // Ask the server to analyse; it writes analysis/{id}, which the student and teachers can read.
    // The free server sleeps when idle and takes up to a minute to wake, so busy/asleep answers are retried.
    requestAnalysis: (recId) => withRetries(async () => {
      const token = await auth.currentUser.getIdToken();
      let r;
      try {
        r = await fetch(`${CONFIG.API_URL}/analyze-recording`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ recording_id: recId }),
        });
      } catch {
        throw retryable("Couldn't reach the analysis server. It may be waking up or restarting. Wait a minute and try again.");
      }
      const body = await r.json().catch(() => ({}));
      if ([502, 503, 504].includes(r.status)) throw retryable(body.detail || "The analysis server is starting up.");
      if (!r.ok) throw new Error(body.detail || `Analysis failed (${r.status}).`);
      if (body.status === "error") throw new Error(body.detail || "Analysis failed.");
    }),
    async getAnalysis(recId) {
      try {
        const snap = await F.getDoc(F.doc(db, "analysis", recId));
        return snap.exists() ? snap.data() : null;
      } catch { return null; }          // not written yet (rules can't check the owner of a missing doc)
    },
    async listMine(uid, passageId, week) {
      const where = [F.where("uid", "==", uid), F.where("passageId", "==", passageId), F.where("week", "==", week)];
      return withAnalysis(F.query(recs, ...where), F.query(F.collection(db, "analysis"), ...where));
    },
    async listAllMine(uid) {
      const w = F.where("uid", "==", uid);
      return withAnalysis(F.query(recs, w), F.query(F.collection(db, "analysis"), w));
    },
    // Teachers: recordings with the tool's analysis attached as rec.analysis
    async listClass(className, passageId, week) {
      const where = [F.where("className", "==", className), F.where("passageId", "==", passageId), F.where("week", "==", week)];
      const [rs, an] = await Promise.all([
        F.getDocs(F.query(recs, ...where)), F.getDocs(F.query(F.collection(db, "analysis"), ...where))]);
      const byId = new Map(an.docs.map((d) => [d.id, d.data()]));
      return snapToList(rs).map((r) => ({ ...r, analysis: byId.get(r.id) || null })).sort((a, b) => a.createdAt - b.createdAt);
    },
    async listStudents(className) {
      const q = F.query(F.collection(db, "users"), F.where("role", "==", "student"), F.where("className", "==", className));
      return (await F.getDocs(q)).docs.map((d) => ({ uid: d.id, ...d.data() }));
    },
    async listClasses() {
      const q = F.query(F.collection(db, "users"), F.where("role", "==", "student"));
      const set = new Set((await F.getDocs(q)).docs.map((d) => d.data().className));
      return [...set].filter(Boolean).sort();
    },
    async audioUrl(rec) {
      const snap = await F.getDoc(F.doc(db, "audio", rec.audioPath));
      if (!snap.exists()) return null;
      const { data, contentType } = snap.data();
      return URL.createObjectURL(new Blob([data.toUint8Array()], { type: contentType }));
    },
    // Delete a recording with its audio and analysis. Students: only their own, before approval (rules enforce).
    async deleteRecording(rec) {
      const batch = F.writeBatch(db);
      for (const col of ["analysis", "audio", "recordings"]) batch.delete(F.doc(db, col, rec.id));
      await batch.commit();
    },
    // Teachers: a whole class across all weeks and passages, with the tool's analysis.
    async listClassHistory(className) {
      const w = F.where("className", "==", className);
      const [rs, an] = await Promise.all([F.getDocs(F.query(recs, w)), F.getDocs(F.query(F.collection(db, "analysis"), w))]);
      const byId = new Map(an.docs.map((d) => [d.id, d.data()]));
      return snapToList(rs).map((r) => ({ ...r, analysis: byId.get(r.id) || null }));
    },
    // Teachers: one student's recordings across all weeks and passages, with the tool's analysis.
    async listStudentHistory(studentId) {
      const w = F.where("studentId", "==", studentId);
      const [rs, an] = await Promise.all([F.getDocs(F.query(recs, w)), F.getDocs(F.query(F.collection(db, "analysis"), w))]);
      const byId = new Map(an.docs.map((d) => [d.id, d.data()]));
      return snapToList(rs).map((r) => ({ ...r, analysis: byId.get(r.id) || null })).sort((a, b) => a.createdAt - b.createdAt);
    },
    // Teachers: photo thumbnails uploaded with scripts/upload_photos.py (cached for the session).
    async loadPhotos(students) {
      await Promise.all(students.filter((s) => s.hasPhoto && !photoCache.has(s.uid)).map(async (s) => {
        try {
          const snap = await F.getDoc(F.doc(db, "photos", s.uid));
          if (snap.exists()) {
            const { data, contentType } = snap.data();
            photoCache.set(s.uid, URL.createObjectURL(new Blob([data.toUint8Array()], { type: contentType })));
          }
        } catch { /* fall back to link or initials */ }
      }));
      for (const s of students) s.photoSrc = photoCache.get(s.uid) || s.photoUrl || "";
    },
    async approve(recId, review) {
      await F.updateDoc(F.doc(db, "recordings", recId), {
        review: { ...review, approvedBy: auth.currentUser.uid, approvedAt: Date.now() },
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Demo mode: accounts below, data kept in this browser (localStorage + IndexedDB)
// ---------------------------------------------------------------------------
const DEMO_USERS = [
  { id: "T-001", role: "teacher", name: "Demo Teacher" },
  ...["0147", "0152", "0158", "0163", "0170", "0174"].map((n, i) => ({
    id: `DGI-2026-${n}`, role: "student", className: "9B", roll: String(i + 1).padStart(2, "0"),
  })),
];
const DEMO_PASSWORD = "demo";


function demoStore() {
  const KEY = "readaloud.demo.recordings";
  const SESSION = "readaloud.demo.session";
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
  const write = (list) => localStorage.setItem(KEY, JSON.stringify(list));
  const toProfile = (u) => u && ({ uid: u.id, role: u.role, studentId: u.role === "student" ? u.id : "",
                                    className: u.className || "", roll: u.roll || "", name: u.name || "" });
  let listener = null;

  const idb = new Promise((res, rej) => {
    const r = indexedDB.open("readaloud-demo", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("audio");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const blobOp = async (mode, fn) => {
    const db = await idb;
    return new Promise((res, rej) => {
      const tx = db.transaction("audio", mode);
      const req = fn(tx.objectStore("audio"));
      tx.oncomplete = () => res(req?.result);
      tx.onerror = () => rej(tx.error);
    });
  };

  return {
    mode: "demo",
    demoUsers: DEMO_USERS.map((u) => u.id),
    demoPassword: DEMO_PASSWORD,
    onUser(cb) {
      listener = cb;
      const id = sessionStorage.getItem(SESSION);
      cb(toProfile(DEMO_USERS.find((u) => u.id === id)));
      return () => { listener = null; };
    },
    async signIn(id, password) {
      const u = DEMO_USERS.find((x) => x.id.toLowerCase() === id.trim().toLowerCase());
      if (!u || password !== DEMO_PASSWORD) throw new Error("That ID and password don't match.");
      sessionStorage.setItem(SESSION, u.id);
      const p = toProfile(u); listener?.(p); return p;
    },
    async signOut() { sessionStorage.removeItem(SESSION); listener?.(null); },
    async signInWithGoogle() { throw new Error("Google sign-in works once Firebase is connected (demo mode uses IDs)."); },
    getToken: async () => null,

    async addRecording({ blob, ext, owner, passageId, week, readNumber, trimStart = null, trimEnd = null, retakes = 0 }) {
      const id = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await blobOp("readwrite", (s) => s.put(blob, id));
      const list = read();
      list.push({ id, uid: owner.uid || null, studentId: owner.studentId, className: owner.className,
                  roll: owner.roll || "", passageId, week, readNumber, audioPath: id, ext,
                  createdAt: Date.now(), analysisStatus: "pending", review: null, analysis: null,
                  trimStart, trimEnd, retakes });
      write(list);
      return id;
    },
    // Demo: the browser sends the file to /analyze and keeps the result locally.
    requestAnalysis: (recId) => withRetries(async () => {
      const rec = read().find((r) => r.id === recId);
      const blob = await blobOp("readonly", (s) => s.get(recId));
      const fd = new FormData();
      fd.append("audio", blob, `reading.${rec.ext || "webm"}`);
      fd.append("passage_id", rec.passageId);
      if (rec.trimStart != null) fd.append("trim_start", rec.trimStart);
      if (rec.trimEnd != null) fd.append("trim_end", rec.trimEnd);
      let r;
      try { r = await fetch(`${CONFIG.API_URL}/analyze`, { method: "POST", body: fd }); }
      catch { throw retryable("Couldn't reach the analysis server."); }
      const body = await r.json().catch(() => ({}));
      if ([502, 503, 504].includes(r.status)) throw retryable(body.detail || "The analysis server is starting up.");
      const list = read(), x = list.find((y) => y.id === recId);
      x.analysis = r.ok ? { features: body.features, result: body.result }
                        : { features: null, result: { status: "unsure", concerns: [], quality: [body.detail || "Analysis failed."] } };
      x.analysisStatus = r.ok ? "done" : "error";
      write(list);
      if (!r.ok) throw new Error(body.detail || "Analysis failed.");
    }),
    async listMine(uid, passageId, week) {
      return read().filter((r) => r.uid === uid && r.passageId === passageId && r.week === week);
    },
    async listAllMine(uid) { return read().filter((r) => r.uid === uid); },
    async getAnalysis(recId) { return read().find((r) => r.id === recId)?.analysis || null; },
    async listClass(className, passageId, week) {
      return read().filter((r) => r.className === className && r.passageId === passageId && r.week === week);
    },
    async listStudents(className) {
      return DEMO_USERS.filter((u) => u.role === "student" && u.className === className)
        .map((u) => ({ uid: u.id, studentId: u.id, className: u.className, roll: u.roll, photoUrl: u.photoUrl || "" }));
    },
    async loadPhotos(students) { for (const s of students) s.photoSrc = s.photoUrl || ""; },
    async deleteRecording(rec) {
      write(read().filter((r) => r.id !== rec.id));
      await blobOp("readwrite", (s) => s.delete(rec.id));
    },
    async listClassHistory(className) { return read().filter((r) => r.className === className); },
    async listStudentHistory(studentId) {
      return read().filter((r) => r.studentId === studentId).sort((a, b) => a.createdAt - b.createdAt);
    },
    async listClasses() { return [...new Set(DEMO_USERS.filter((u) => u.className).map((u) => u.className))]; },
    async audioUrl(rec) {
      const blob = await blobOp("readonly", (s) => s.get(rec.audioPath));
      return blob ? URL.createObjectURL(blob) : null;
    },
    async approve(recId, review) {
      const list = read();
      const r = list.find((x) => x.id === recId);
      if (r) r.review = { ...review, approvedBy: "demo", approvedAt: Date.now() };
      write(list);
    },
  };
}
