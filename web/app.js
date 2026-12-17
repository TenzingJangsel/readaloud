import { CONFIG } from "./config.js";
import { createStore, isoWeek, MAX_AUDIO_BYTES } from "./data.js";

const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const weekLabel = (w) => `Week ${Number(w.split("-W")[1])}`;

let store, me = null, passages = null;

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
const api = {
  async passages() {
    if (passages) return passages;
    const r = await fetch(`${CONFIG.API_URL}/passages`);
    if (!r.ok) throw new Error("Could not load the passage.");
    return (passages = await r.json());
  },
  async compress(blob, filename) {
    const fd = new FormData();
    fd.append("audio", blob, filename);
    const token = await store.getToken();
    const r = await fetch(`${CONFIG.API_URL}/compress`, {
      method: "POST", body: fd, headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!r.ok) throw new Error("Could not shrink the recording.");
    return r.blob();
  },
};

// Make sure a recording fits in the database; shrink it with the service if not.
async function fitAudio(blob, filename, ext) {
  if (blob.size <= MAX_AUDIO_BYTES) return { blob, ext };
  const small = await api.compress(blob, filename);
  if (small.size > MAX_AUDIO_BYTES) throw new Error("Recording is too long to save. Keep it under about 4 minutes.");
  return { blob: new Blob([small], { type: "audio/webm" }), ext: "webm" };
}


// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------
function setHeader() {
  $("#school").textContent = CONFIG.SCHOOL_NAME;
  $("#who").textContent = me ? (me.role === "student" ? (me.needsSetup ? me.email : `${me.studentId} · Class ${me.className}`) : `${me.name || "Teacher"}`) : "";
  $("#signout").hidden = !me;
  const b = $("#banner");
  b.hidden = store.mode !== "demo";
  b.firstElementChild.textContent = "Demo mode: data stays in this browser. Add your Firebase settings in config.js to go live.";
}

function route() {
  setHeader();
  if (!me) return renderLogin();
  if (me.needsSetup) return renderSetup();
  if (me.role === "teacher") return renderDashboard();
  return renderStudent();
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------
function renderLogin(error = "") {
  const demo = store.mode === "demo"
    ? `<p class="note">Demo accounts: students ${store.demoUsers.filter((u) => u.startsWith("DGI")).slice(0, 2).join(", ")}…, teacher T-001. Password: <strong>${store.demoPassword}</strong></p>` : "";
  view.innerHTML = `
  <div class="login">
    <div class="login-intro">
      <span class="eyebrow">Weekly reading</span>
      <h1 class="title">Read-Aloud Assessment</h1>
      <p class="lead" style="font-size:17px;max-width:440px">Students record the weekly passage. Teachers see who may need help, and listen where it matters.</p>
    </div>
    <div class="login-col">
    <button class="btn google" id="googleBtn" type="button">
      <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.8 6.1C12.3 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.7-4.1-13.6-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z"/></svg>
      Sign in with your @${esc(CONFIG.GOOGLE_DOMAIN)} account
    </button>
    <p class="or"><span>or sign in with your ID</span></p>
    <form id="loginForm" novalidate>
      <fieldset class="roles">
        <legend>I am a</legend>
        <label class="radio"><input type="radio" name="role" value="student" checked>Student</label>
        <label class="radio"><input type="radio" name="role" value="teacher">Teacher</label>
      </fieldset>
      <div class="field">
        <label for="uid" id="uidLabel">Student ID</label>
        <input id="uid" name="uid" autocomplete="username" required>
      </div>
      <div class="field">
        <label for="pw">Password</label>
        <input id="pw" name="pw" type="password" autocomplete="current-password" required>
      </div>
      <p class="error" id="loginErr" role="alert">${esc(error)}</p>
      <button class="btn primary" type="submit" style="height:48px;justify-content:center;font-size:15px">Sign in</button>
      <p class="note">Forgot your password? Ask your class teacher. Recordings are seen only by English teachers.</p>
      ${demo}
    </form>
    </div>
  </div>`;
  $("#googleBtn").onclick = async () => {
    $("#googleBtn").disabled = true;
    try { me = await store.signInWithGoogle(); route(); }
    catch (err) { renderLogin(err.message || "Could not sign in with Google."); }
  };
  const form = $("#loginForm");
  form.role.forEach((r) => r.addEventListener("change", () => {
    $("#uidLabel").textContent = form.role.value === "teacher" ? "Staff ID" : "Student ID";
  }));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Signing in…";
    try {
      me = await store.signIn(form.uid.value, form.pw.value);
      route();
    } catch (err) {
      renderLogin(err.message || "Could not sign in.");
    }
  });
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
const TIER_NAMES = { 1: "Needs Support", 2: "Developing", 3: "Average", 4: "Good", 5: "Fluent" };
const tierText = (t) => (TIER_NAMES[t] ? `${t}/5 · ${TIER_NAMES[t]}` : "–");
const tierClass = (t) => (t <= 2 ? "listen" : t >= 4 ? "ok" : "unsure");
const STATUS_TEXT = { listen: "Worth a listen", unsure: "Unsure", ok: "On track" };
const exprWord = (st) => (st == null ? "–" : st < 1.7 ? "Flat" : st < 2.5 ? "Moderate" : "Expressive");
const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const round = (x) => (x == null ? "–" : Math.round(x));
const fmtDate = (ms) => new Date(ms).toLocaleDateString([], { day: "numeric", month: "short" });
const passageTitle = (id) => passages?.find((p) => p.id === id)?.title || id;

// Numbers a teacher releases to the student along with the level.
function releasedNumbers(f) {
  if (!f) return null;
  return { wcpm: f.wcpm ?? null, wpm: f.wpm, accuracy: f.accuracy ?? null, long_pauses: f.long_pauses,
           stuck_pauses: f.stuck_pauses ?? null, phrasing: f.phrasing ?? null, pitch_sd_st: f.pitch_sd_st,
           stuck_words: f.stuck_words || [], pause_placement: f.model_inputs?.pause_placement ?? null };
}

// One analysis request per recording at a time (the result screen, My results and the
// teacher's page may all ask). Failures are remembered for this visit so they can be shown.
const analysing = new Map();
const analyseFailed = new Map();
function analyse(recId) {
  if (!analysing.has(recId)) {
    analyseFailed.delete(recId);
    const p = store.requestAnalysis(recId)
      .catch((e) => { analyseFailed.set(recId, e.message); throw e; })
      .finally(() => analysing.delete(recId));
    analysing.set(recId, p);
  }
  return analysing.get(recId);
}
// The free server sleeps when idle; wake it while the student is still reading.
const wakeServer = () => { if (CONFIG.API_URL) fetch(`${CONFIG.API_URL}/health`).catch(() => {}); };

// What a student sees for one reading: the tool's level straight away, the teacher's
// comment and a "checked" mark once approved.
function studentResultBody(r) {
  const a = r.analysis, res = a?.result, rv = r.review;
  if (!a) {
    if (analysing.has(r.id) || !analyseFailed.has(r.id)) {
      return `<p style="margin:0"><span class="status unsure">Analysing…</span> <span class="note">Your result will appear here in a minute or two.</span></p>`;
    }
    return `<p style="margin:0"><span class="status listen">Not analysed yet</span> <span class="note">${esc(analyseFailed.get(r.id))}</span></p>
      <div><button class="btn" data-retry="${esc(r.id)}">Try again</button></div>`;
  }
  if (!res?.tier) {
    return `<p style="margin:0"><span class="status listen">Couldn't analyse</span> <span class="note">${esc(a.error || "Something went wrong with this recording.")} You can record it again.</span></p>
      ${a.error && /Try again/.test(a.error) ? `<div><button class="btn" data-retry="${esc(r.id)}">Try again</button></div>` : ""}`;
  }
  const level = rv?.level ?? res.tier, n = releasedNumbers(a.features);
  const tips = res.tips || [];
  return `
    <p style="margin:0;display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center">
      <span class="status ${tierClass(level)}">${esc(tierText(level))}</span>
      ${rv ? `<span class="checked">✓ Checked by your teacher</span>` : `<span class="note">Not yet checked by your teacher</span>`}</p>
    ${rv?.note ? `<p style="margin:0;line-height:1.55"><strong>Teacher:</strong> ${esc(rv.note)}</p>` : ""}
    ${n ? `<p class="note">${n.accuracy != null ? `${pct(n.accuracy)} words correct · ${round(n.wcpm)} words correct/min` : `${round(n.wpm)} words/min`} · ${n.long_pauses} long pause${n.long_pauses === 1 ? "" : "s"} · expression ${exprWord(n.pitch_sd_st).toLowerCase()}${n.stuck_words?.length ? ` · practise: ${esc([...new Set(n.stuck_words)].slice(0, 5).join(", "))}` : ""}</p>` : ""}
    <p class="note">${tips.length ? `Work on: ${esc(tips.join(", "))}.` : "No obvious weak spots. Keep it up."}</p>
    ${res.quality?.length ? `<p class="note">This recording may be unclear (noise, low volume or a skipped part), so your teacher will listen to check it.</p>` : ""}`;
}

// ---------------------------------------------------------------------------
// First Google sign-in for a student: class and roll number, asked once
// ---------------------------------------------------------------------------
function renderSetup(error = "") {
  view.innerHTML = `
  <div class="read" style="max-width:520px">
    <span class="eyebrow">First sign-in</span>
    <h1 class="title" style="font-size:32px">Welcome, ${esc(me.name || me.studentId)}</h1>
    <p class="lead" style="font-size:15px">Signed in as ${esc(me.email)}. Tell us your class once so your teacher can find your readings.</p>
    <form id="setupForm" style="display:flex;flex-direction:column;gap:18px">
      <div class="field"><label for="sClass">Class</label><input id="sClass" required placeholder="e.g. 9B" autocomplete="off"></div>
      <div class="field"><label for="sRoll">Roll number</label><input id="sRoll" inputmode="numeric" placeholder="e.g. 14" autocomplete="off"></div>
      <p class="error" role="alert">${esc(error)}</p>
      <button class="btn primary" type="submit" style="height:48px;justify-content:center">Continue</button>
      <p class="note">If this is wrong later, ask your teacher or the admin to fix it.</p>
    </form>
  </div>`;
  $("#setupForm").onsubmit = async (e) => {
    e.preventDefault();
    const className = $("#sClass").value.trim().toUpperCase().replace(/\s+/g, "");
    const digits = $("#sRoll").value.replace(/\D/g, "");
    if (!/^[0-9]{1,2}[A-Z]{0,2}$/.test(className)) return renderSetup("Enter your class like 9B or 10A.");
    try { me = await store.completeSetup({ className, roll: digits ? digits.padStart(2, "0") : "" }); route(); }
    catch (err) { renderSetup(err.message); }
  };
}

// ---------------------------------------------------------------------------
// Student: tabs "This week's reading" and "My results"
// ---------------------------------------------------------------------------
let recorderCleanup = null;
let studentTab = "read";

function studentShell(inner) {
  return `<div class="read">
    <div class="tabs" role="tablist" aria-label="Student pages">
      <button class="tab" role="tab" data-st="read" aria-selected="${studentTab === "read"}">This week's reading</button>
      <button class="tab" role="tab" data-st="results" aria-selected="${studentTab === "results"}">My results</button>
      <button class="tab" role="tab" data-st="progress" aria-selected="${studentTab === "progress"}">My progress</button>
    </div>${inner}</div>`;
}
function bindStudentTabs() {
  view.querySelectorAll("[data-st]").forEach((b) => (b.onclick = () => { studentTab = b.dataset.st; renderStudent(); }));
}
function renderStudent(flash = "") {
  recorderCleanup?.(); recorderCleanup = null;
  if (studentTab === "progress") return renderMyResults("progress");
  return studentTab === "results" ? renderMyResults("results") : renderRead(flash);
}

async function renderRead(flash = "") {
  view.innerHTML = studentShell(`<p class="note">Loading…</p>`); bindStudentTabs();
  let passage, mine;
  const week = isoWeek();
  try {
    passage = (await api.passages()).find((p) => p.id === CONFIG.CURRENT_PASSAGE_ID);
    mine = await store.listMine(me.uid, passage.id, week);
  } catch (e) {
    view.innerHTML = studentShell(`<p class="error">${esc(e.message)} Check your internet and try again.</p>`); bindStudentTabs();
    return;
  }
  const readNumber = mine.reduce((m, r) => Math.max(m, r.readNumber || 0), 0) + 1;
  wakeServer();

  view.innerHTML = studentShell(`
    <div style="display:flex;flex-direction:column;gap:10px">
      <span class="eyebrow">${weekLabel(week)} · Reading ${readNumber}${mine.length ? ` · ${mine.length} submitted this week` : ""}</span>
      <h1 class="title">${esc(passage.title)}</h1>
      <p class="lead" style="font-size:15px">Read the passage aloud, clearly and at your normal pace. If you make a mistake, keep going.</p>
    </div>
    ${flash ? `<div class="done-box"><strong>${esc(flash)}</strong></div>` : ""}
    <article class="passage">${passage.paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}</article>
    <div class="recorder">
      <span class="rec-state" id="recState"><span class="dot" aria-hidden="true"></span><span id="recLabel">Ready</span></span>
      <span class="timer" id="timer" aria-label="Time recorded">0:00</span>
      <canvas class="wave" id="wave" aria-hidden="true"></canvas>
      <button class="btn primary" id="recBtn">Start reading</button>
    </div>
    <p class="note" id="recNote">You can record as many readings as you like. You'll see your result as soon as you submit.</p>`);
  bindStudentTabs();
  setupRecorder({ passage, week, readNumber });
}

function setupRecorder({ passage, week, readNumber }) {
  const canvas = $("#wave"), ctx = canvas.getContext("2d");
  const btn = $("#recBtn"), label = $("#recLabel"), state = $("#recState"), timer = $("#timer"), note = $("#recNote");
  const levels = [];
  let stream, audioCtx, analyser, mediaRec, chunks = [], raf, startedAt, live = false;

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const bars = Math.floor(w / 6);
    const peak = Math.max(0.02, ...levels.slice(-600));   // auto-scale so quiet voices still show
    for (let i = 0; i < bars; i++) {
      const lv = levels[levels.length - bars + i];
      const bh = lv === undefined ? 4 : Math.max(4, Math.min(h, (lv / peak) * h * 0.95));
      ctx.fillStyle = lv === undefined ? "#D5DAE2" : "#1E3A5F";
      ctx.beginPath(); ctx.roundRect(i * 6, (h - bh) / 2, 3, bh, 1.5); ctx.fill();
    }
  }
  draw();

  function tick() {
    if (!live) return;
    const buf = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buf);
    let sum = 0; for (const v of buf) sum += v * v;
    levels.push(Math.sqrt(sum / buf.length));
    if (levels.length > 2000) levels.splice(0, 1000);
    const secs = (performance.now() - startedAt) / 1000;
    timer.textContent = fmtTime(secs);
    if (secs >= CONFIG.MAX_RECORD_SECONDS) { stop(); return; }
    draw();
    raf = setTimeout(() => requestAnimationFrame(tick), 60);
  }

  async function start() {
    btn.disabled = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch {
      note.textContent = "Microphone access was blocked. Allow the microphone in your browser and try again.";
      btn.disabled = false; return;
    }
    audioCtx = new AudioContext();
    analyser = audioCtx.createAnalyser(); analyser.fftSize = 1024;
    audioCtx.createMediaStreamSource(stream).connect(analyser);
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || "";
    mediaRec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 });
    chunks = [];
    mediaRec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mediaRec.onstop = save;
    mediaRec.start(1000);
    startedAt = performance.now(); live = true;
    state.classList.add("live"); label.textContent = "Recording";
    btn.textContent = "Stop and save"; btn.disabled = false;
    note.textContent = "Read the whole passage, then press Stop and save.";
    tick();
  }

  function stop() {
    if (!live) return;
    live = false; clearTimeout(raf);
    btn.disabled = true; btn.textContent = "Saving…";
    state.classList.remove("live"); label.textContent = "Saving";
    mediaRec.stop();
    stream.getTracks().forEach((t) => t.stop());
    audioCtx.close();
  }

  async function save() {
    const blob = new Blob(chunks, { type: mediaRec.mimeType || "audio/webm" });
    const ext = blob.type.includes("mp4") ? "m4a" : "webm";
    if ((performance.now() - startedAt) / 1000 < 5) {
      label.textContent = "Ready"; btn.textContent = "Start reading"; btn.disabled = false;
      note.textContent = "That recording was too short. Press Start reading and read the whole passage.";
      return;
    }
    window.removeEventListener("resize", onResize);
    showReview({ blob, ext, passage, week, readNumber });
  }

  btn.addEventListener("click", () => (live ? stop() : start()));
  const onResize = () => draw();
  window.addEventListener("resize", onResize);
  recorderCleanup = () => {
    window.removeEventListener("resize", onResize);
    if (live) { live = false; clearTimeout(raf); mediaRec?.stop(); stream?.getTracks().forEach((t) => t.stop()); audioCtx?.close(); }
  };
}

// ---- Review before submitting: listen back, trim start/end, record again or submit ----
const retakeCount = {};                 // per reading number, until it is submitted
const fmtSec = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

async function showReview({ blob, ext, passage, week, readNumber }) {
  const box = $(".recorder"), note = $("#recNote");
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  let buf = null;
  try {
    const ac = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 44100);
    buf = await ac.decodeAudioData(await blob.arrayBuffer());
  } catch { /* some browsers can't decode; trimming is then skipped */ }
  const dur = buf?.duration || 0;
  let s = 0, e = dur, raf = null;

  box.classList.add("review");
  box.innerHTML = `
    <div class="review-head"><strong>Check your recording before you submit</strong><span class="note" id="revLen"></span></div>
    ${dur ? `<canvas id="revWave" class="rev-wave" aria-hidden="true"></canvas>
    <div class="trim-row">
      <div class="field"><label for="trimS">Start at <span id="trimSv"></span></label><input type="range" id="trimS" min="0" max="${dur.toFixed(1)}" step="0.1" value="0"></div>
      <div class="field"><label for="trimE">End at <span id="trimEv"></span></label><input type="range" id="trimE" min="0" max="${dur.toFixed(1)}" step="0.1" value="${dur.toFixed(1)}"></div>
    </div>
    <p class="note" style="margin:0">Trim silence or a false start at the beginning or end. Parts in the middle can't be cut, because pauses are part of the assessment.</p>` : ""}
    <div class="rev-actions">
      <button class="btn" id="revPlay">Play</button>
      <button class="btn" id="revRedo">Record again</button>
      <span class="spacer"></span>
      <button class="btn primary" id="revSubmit">Submit reading ${readNumber}</button>
    </div>`;
  note.textContent = "Not submitted yet. Your teacher only gets it when you press Submit.";

  const canvas = $("#revWave"), playBtn = $("#revPlay");
  function draw() {
    $("#revLen").textContent = `Length ${fmtSec(e - s)}`;
    if (!canvas) return;
    $("#trimSv").textContent = fmtSec(s); $("#trimEv").textContent = fmtSec(e);
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx = canvas.getContext("2d"); ctx.scale(dpr, dpr);
    const data = buf.getChannelData(0), step = Math.max(1, Math.floor(data.length / w));
    let peak = 0; for (let i = 0; i < data.length; i += 11) peak = Math.max(peak, Math.abs(data[i]));
    for (let x = 0; x < w; x++) {
      let mx = 0;
      for (let i = x * step; i < (x + 1) * step && i < data.length; i++) mx = Math.max(mx, Math.abs(data[i]));
      const t = (x / w) * dur, bh = Math.max(1, (mx / (peak || 1)) * (h - 6));
      ctx.fillStyle = t >= s && t <= e ? "#1E3A5F" : "#C9CED8";
      ctx.fillRect(x, (h - bh) / 2, 1, bh);
    }
    ctx.fillStyle = "#B3342B";
    for (const t of [s, e]) ctx.fillRect(Math.min(w - 2, (t / dur) * w), 0, 2, h);
    if (!audio.paused) { ctx.fillStyle = "#1F2430"; ctx.fillRect((audio.currentTime / dur) * w, 0, 1, h); }
  }
  draw();

  const sIn = $("#trimS"), eIn = $("#trimE");
  sIn?.addEventListener("input", () => { s = Math.min(Number(sIn.value), e - 5); sIn.value = s; stopPlay(); draw(); });
  eIn?.addEventListener("input", () => { e = Math.max(Number(eIn.value), s + 5); eIn.value = e; stopPlay(); draw(); });

  function tick() { if (dur && audio.currentTime >= e) stopPlay(); draw(); if (!audio.paused) raf = requestAnimationFrame(tick); }
  function stopPlay() { audio.pause(); cancelAnimationFrame(raf); playBtn.textContent = "Play"; }
  playBtn.onclick = () => {
    if (!audio.paused) { stopPlay(); draw(); return; }
    audio.currentTime = s; audio.play().catch(() => {}); playBtn.textContent = "Pause"; tick();
  };
  const onResize = () => draw();
  window.addEventListener("resize", onResize);
  const cleanup = () => { stopPlay(); window.removeEventListener("resize", onResize); URL.revokeObjectURL(url); };
  recorderCleanup = cleanup;

  $("#revRedo").onclick = () => {
    retakeCount[readNumber] = (retakeCount[readNumber] || 0) + 1;
    cleanup(); renderStudent();
  };
  $("#revSubmit").onclick = async () => {
    const buttons = box.querySelectorAll("button, input"); buttons.forEach((b) => (b.disabled = true));
    stopPlay(); note.textContent = "Saving…";
    const trimmed = dur && (s > 0.05 || e < dur - 0.05);
    try {
      const fit = await fitAudio(blob, `reading.${ext}`, ext);
      const id = await store.addRecording({
        ...fit, owner: me, passageId: passage.id, week, readNumber,
        trimStart: trimmed ? Math.round(s * 10) / 10 : null, trimEnd: trimmed ? Math.round(e * 10) / 10 : null,
        retakes: retakeCount[readNumber] || 0,
      });
      delete retakeCount[readNumber];
      analyse(id).catch(() => {});
      cleanup();
      renderSubmitted(id, readNumber);
    } catch (err) {
      note.textContent = `Could not save: ${err.message}. Try again, or tell your teacher.`;
      buttons.forEach((b) => (b.disabled = false));
    }
  };
}

// Straight after Submit: wait for the analysis, then show the result.
async function renderSubmitted(recId, readNumber) {
  studentTab = "read";
  view.innerHTML = studentShell(`
    <div style="display:flex;flex-direction:column;gap:10px">
      <span class="eyebrow">Reading ${readNumber} submitted</span>
      <h1 class="title">Your result</h1>
    </div>
    <div class="result-item" data-waiting="${esc(recId)}" aria-live="polite">
      <p style="margin:0" class="analysing"><span class="spinner" aria-hidden="true"></span>
        <span id="waitText">Analysing your reading. This usually takes under a minute.</span></p>
    </div>
    <div class="item-actions">
      <button class="btn primary" id="readAgain">Read again</button>
      <button class="btn" id="allResults">See all my results</button>
    </div>`);
  bindStudentTabs();
  $("#readAgain").onclick = () => { studentTab = "read"; renderStudent(); };
  $("#allResults").onclick = () => { studentTab = "results"; renderStudent(); };
  const box = () => view.querySelector(`[data-waiting="${CSS.escape(recId)}"]`);
  const started = Date.now();
  const tick = setInterval(() => {
    const t = $("#waitText");
    if (!box() || !t) return clearInterval(tick);
    const s = (Date.now() - started) / 1000;
    if (s > 25) t.textContent = "Still working. The server may be waking up, which can take a minute or two. You can leave this page; your result will be in My results.";
  }, 1000);
  try { await analyse(recId); } catch { /* shown below */ }
  clearInterval(tick);
  if (!box()) return;                       // the student moved on; My results will show it
  const rec = { id: recId, review: null, analysis: await store.getAnalysis(recId) };
  if (!box()) return;
  box().innerHTML = studentResultBody(rec);
  bindRetryButtons(box(), () => renderSubmitted(recId, readNumber));
}

function bindRetryButtons(root, after) {
  root.querySelectorAll("[data-retry]").forEach((b) => (b.onclick = async () => {
    b.disabled = true; b.textContent = "Analysing…";
    try { await analyse(b.dataset.retry); } catch { /* shown after re-render */ }
    after();
  }));
}

// Play only the part the student kept.
function limitPlayback(audio, rec) {
  const s = rec.trimStart ?? 0, e = rec.trimEnd ?? null;
  if (!s && e == null) return;
  audio.addEventListener("loadedmetadata", () => { if (audio.currentTime < s) audio.currentTime = s; });
  audio.addEventListener("play", () => { if (audio.currentTime < s || (e != null && audio.currentTime >= e - 0.05)) audio.currentTime = s; });
  audio.addEventListener("timeupdate", () => { if (e != null && audio.currentTime >= e) { audio.pause(); audio.currentTime = s; } });
}

// ---- My results ------------------------------------------------------------
async function renderMyResults(mode = "results") {
  view.innerHTML = studentShell(`<p class="note">Loading…</p>`); bindStudentTabs();
  let mine;
  try { [mine] = await Promise.all([store.listAllMine(me.uid), api.passages()]); }
  catch (e) { view.innerHTML = studentShell(`<p class="error">${esc(e.message)}</p>`); bindStudentTabs(); return; }

  // Reading order = week, then reading number (not upload time: teachers can upload older weeks later).
  const order = (a, b) => a.week.localeCompare(b.week) || (a.readNumber - b.readNumber) || (a.createdAt - b.createdAt);
  mine.sort(order);
  const approved = mine.filter((r) => r.review);
  // Every analysed reading counts, checked by the teacher or not.
  const scored = mine.filter((r) => r.analysis?.result?.tier);
  const levelOf = (r) => Number(r.review?.level ?? r.analysis.result.tier);
  const nums = scored.map((r) => releasedNumbers(r.analysis.features)).filter(Boolean);
  const avg = (k) => { const v = nums.map((n) => n[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const hasAcc = nums.some((n) => n.accuracy != null);
  const latest = scored[scored.length - 1];
  const pace = (n) => n.wcpm ?? n.wpm;

  const tiles = scored.length ? `
    <div class="stats">
      <div class="stat"><span class="note">Latest level</span><strong>${levelOf(latest)}/5</strong><span class="note">${esc(TIER_NAMES[levelOf(latest)] || "")}</span></div>
      <div class="stat"><span class="note">${hasAcc ? "Avg. words correct / min" : "Avg. words / min"}</span><strong>${round(hasAcc ? avg("wcpm") : avg("wpm"))}</strong></div>
      ${hasAcc ? `<div class="stat"><span class="note">Avg. accuracy</span><strong>${pct(avg("accuracy"))}</strong></div>` : ""}
      <div class="stat"><span class="note">Avg. long pauses</span><strong>${avg("long_pauses") == null ? "–" : avg("long_pauses").toFixed(1)}</strong></div>
      <div class="stat"><span class="note">Expression</span><strong class="word">${exprWord(avg("pitch_sd_st"))}</strong></div>
    </div>` : "";

  const progress = progressSection(scored.map((r) => {
    const n = releasedNumbers(r.analysis.features);
    return { week: r.week, level: levelOf(r), pace: n ? pace(n) : null, accuracy: n?.accuracy ?? null };
  }), { paceTitle: hasAcc ? "Words correct / min" : "Words / min",
        empty: "Your overall progress appears here once your readings have been analysed." });

  const items = mine.slice().reverse().map((r) => {
    const rv = r.review;
    const body = studentResultBody(r);
    return `<li class="result-item">
      <div class="result-head"><strong>${esc(passageTitle(r.passageId))}</strong>
        <span class="note">${weekLabel(r.week)} · Reading ${r.readNumber} · ${fmtDate(r.createdAt)}</span></div>
      ${body}
      <div class="item-actions">
        <button class="btn" data-play="${esc(r.id)}">Play my recording</button>
        ${rv ? "" : `<button class="btn danger" data-del="${esc(r.id)}">Delete</button>`}
      </div>
      <audio data-audio="${esc(r.id)}" controls hidden style="width:100%"></audio>
    </li>`;
  }).join("");

  const intro = `
    <div style="display:flex;flex-direction:column;gap:10px">
      <span class="eyebrow">${me.studentId} · Class ${esc(me.className)}</span>
      <h1 class="title">${mode === "progress" ? "My progress" : "My results"}</h1>
      <p class="lead" style="font-size:15px">${mine.length
        ? `${mine.length} reading${mine.length === 1 ? "" : "s"} recorded, ${scored.length} analysed, ${approved.length} checked by your teacher.`
        : "You haven't recorded a reading yet."}</p>
    </div>`;
  if (mode === "progress") {
    view.innerHTML = studentShell(`${intro}${progress}${tiles ? `<h2 class="section-title">Averages</h2>${tiles}` : ""}`);
    bindStudentTabs();
    return;
  }
  view.innerHTML = studentShell(`${intro}
    ${mine.length ? `<ul class="results">${items}</ul>` : ""}`);
  bindStudentTabs();
  bindDeleteButtons(view, (id) => mine.find((r) => r.id === id), () => renderMyResults());
  bindRetryButtons(view, () => { if (studentTab === "results") renderMyResults(); });
  // Readings left unanalysed (the student closed the page, or the server was asleep): ask again.
  const stale = mine.filter((r) => !r.analysis && !analysing.has(r.id) && !analyseFailed.has(r.id) && Date.now() - r.createdAt > 60_000);
  const waiting = mine.filter((r) => !r.analysis && analysing.has(r.id)).map((r) => analysing.get(r.id));
  for (const r of stale) waiting.push(analyse(r.id));
  if (waiting.length) {
    Promise.allSettled(waiting).then(() => { if (studentTab === "results" && $("ul.results")) renderMyResults(); });
  }
  view.querySelectorAll("[data-play]").forEach((b) => (b.onclick = async () => {
    const rec = mine.find((r) => r.id === b.dataset.play);
    const audio = view.querySelector(`[data-audio="${CSS.escape(rec.id)}"]`);
    b.disabled = true; b.textContent = "Loading…";
    try {
      const url = await store.audioUrl(rec);
      if (!url) throw new Error();
      limitPlayback(audio, rec);
      audio.src = url; audio.hidden = false; b.remove(); audio.play().catch(() => {});
    } catch { b.textContent = "Recording not available"; }
  }));
}

// Overall progress: every checked reading combined. Weeks are averaged into one point each,
// so the charts show the trend over time however many readings a student records.
function progressSection(points, { paceTitle, empty, compact = false }) {
  const mean = (v) => { v = v.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const weeks = [];
  for (const p of points) {
    let w = weeks.find((x) => x.week === p.week);
    if (!w) weeks.push((w = { week: p.week, items: [] }));
    w.items.push(p);
  }
  weeks.sort((a, b) => a.week.localeCompare(b.week));
  const wk = weeks.map((w) => ({ label: weekLabel(w.week), n: w.items.length, level: mean(w.items.map((p) => p.level)),
    pace: mean(w.items.map((p) => p.pace)), accuracy: mean(w.items.map((p) => p.accuracy)) }));
  const acc = points.some((p) => p.accuracy != null);
  const levels = points.map((p) => p.level).filter((x) => x != null);
  const one = (x) => (x == null ? "–" : (Math.round(x * 10) / 10).toString());
  const delta = (a, b, fmt) => {
    if (a == null || b == null) return "–";
    const d = b - a; return `${d > 0 ? "+" : d < 0 ? "−" : "±"}${fmt(Math.abs(d))}`;
  };
  const first = wk[0], last = wk[wk.length - 1];
  const summary = points.length ? `
    <div class="stats">
      <div class="stat"><span class="note">Readings</span><strong>${points.length}</strong><span class="note">over ${wk.length} week${wk.length === 1 ? "" : "s"}</span></div>
      <div class="stat"><span class="note">Average level</span><strong>${one(mean(levels))}/5</strong><span class="note">best ${Math.max(...levels)}/5</span></div>
    </div>
    ${wk.length > 1 ? `<p class="note" style="margin:4px 0 0">Change from the first week (${esc(first.label)}) to now (${esc(last.label)}):</p>
    <div class="stats">
      <div class="stat"><span class="note">Level</span><strong>${delta(first.level, last.level, one)}</strong><span class="note">${one(first.level)} → ${one(last.level)}</span></div>
      <div class="stat"><span class="note">${esc(paceTitle)}</span><strong>${delta(first.pace, last.pace, (d) => Math.round(d))}</strong><span class="note">${round(first.pace)} → ${round(last.pace)}</span></div>
      ${acc ? `<div class="stat"><span class="note">Accuracy</span><strong>${delta(first.accuracy, last.accuracy, (d) => `${Math.round(d * 100)}%`)}</strong><span class="note">${pct(first.accuracy)} → ${pct(last.accuracy)}</span></div>` : ""}
    </div>` : ""}` : "";
  const charts = wk.length > 1 ? `
    <div class="charts">
      ${trendChart(wk.map((w) => ({ y: w.level, label: `${w.label} (${w.n})` })), "Average level per week (1–5)", { lo: 1, hi: 5, step: 1, compact })}
      ${trendChart(wk.map((w) => ({ y: w.pace, label: `${w.label} (${w.n})` })), `${paceTitle}, weekly average`, { compact })}
      ${acc ? trendChart(wk.map((w) => ({ y: w.accuracy == null ? null : w.accuracy * 100, label: `${w.label} (${w.n})` })), "Accuracy (%), weekly average", { lo: 0, hi: 100, step: 25, compact }) : ""}
    </div>` : `<p class="note" style="margin:0">${esc(points.length ? "Charts appear once there are readings from at least two different weeks." : empty)}</p>`;
  return `<section class="progress"><h2 class="section-title">Overall progress</h2>${summary}${charts}</section>`;
}

// Delete button with a second "are you sure" click; onDone re-renders.
function bindDeleteButtons(root, findRec, onDone) {
  root.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!b.dataset.armed) {
      b.dataset.armed = "1"; b.textContent = "Tap again to delete";
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = "Delete"; } }, 4000);
      return;
    }
    b.disabled = true; b.textContent = "Deleting…";
    try { await store.deleteRecording(findRec(b.dataset.del)); onDone(); }
    catch (e) { b.textContent = `Couldn't delete: ${e.message}`; }
  }));
}

// Single-series line chart: one hue, 2px line, 8px dots with hover labels, light grid.
function trendChart(points, yTitle, opts = {}) {
  // compact: drawn for a narrow panel so the text stays readable when it fits ~300 px
  const [W, H, L] = opts.compact ? [340, 170, 34] : [680, 180, 40];
  const R = 16, T = 18, B = 28;
  points = points.filter((p) => p.y != null);
  const ys = points.map((p) => p.y);
  if (ys.length < 2) return "";
  const step0 = opts.step || 20;
  const lo = opts.lo ?? Math.max(0, Math.floor((Math.min(...ys) - 10) / step0) * step0);
  const hi = opts.hi ?? Math.ceil((Math.max(...ys) + 10) / step0) * step0;
  const x = (i) => L + (i * (W - L - R)) / Math.max(1, points.length - 1);
  const y = (v) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const ticks = []; for (let v = lo; v <= hi; v += opts.step || Math.max(20, Math.round((hi - lo) / 4 / 20) * 20)) ticks.push(v);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  return `<figure class="chart" style="margin:0">
    <figcaption class="note" style="margin-bottom:6px">${esc(yTitle)}</figcaption>
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(yTitle)} over time, from ${round(points[0].y)} to ${round(last.y)}">
      ${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#E8E4DB" stroke-width="1"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#5E6470">${v}</text>`).join("")}
      <path d="${path}" fill="none" stroke="#1E3A5F" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${points.map((p, i) => `<g><circle cx="${x(i)}" cy="${y(p.y)}" r="4.5" fill="#1E3A5F" stroke="#FBFAF7" stroke-width="2"/>
        <circle cx="${x(i)}" cy="${y(p.y)}" r="14" fill="transparent"><title>${esc(p.label)}: ${round(p.y)}</title></circle></g>`).join("")}
      <text x="${x(points.length - 1)}" y="${y(last.y) - 12}" text-anchor="end" font-size="12" font-weight="600" fill="#1F2430">${round(last.y)}</text>
      <text x="${L}" y="${H - 8}" font-size="11" fill="#5E6470">${esc(points[0].label)}</text>
      <text x="${W - R}" y="${H - 8}" text-anchor="end" font-size="11" fill="#5E6470">${esc(last.label)}</text>
    </svg></figure>`;
}

// ---------------------------------------------------------------------------
// Teacher dashboard
// ---------------------------------------------------------------------------
const dash = { className: null, passageId: CONFIG.CURRENT_PASSAGE_ID, week: isoWeek(), tab: "check", selected: null, reading: 1, recs: [], students: [] };
const ORDER = { listen: 0, unsure: 1, ok: 2 };

function weeksBack(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(isoWeek(new Date(Date.now() - i * 7 * 86400000)));
  return out;
}
function initials(id) { return esc(String(id).slice(-4)); }
function avatar(student, size) {
  const fallback = `<span class="avatar-fallback" style="width:${size}px;height:${size}px;font-size:${Math.round(size / 3.2)}px">${initials(student.studentId)}</span>`;
  const src = student.photoSrc || student.photoUrl;
  if (!src) return fallback;
  return `<img class="avatar" src="${esc(src)}" alt="Photo of ${esc(student.studentId)}" width="${size}" height="${size}"
    referrerpolicy="no-referrer" loading="lazy" data-fallback="${esc(fallback)}">`;
}
function bindAvatarFallbacks(root) {
  root.querySelectorAll("img.avatar").forEach((img) => {
    const swap = () => { img.outerHTML = img.dataset.fallback; };
    if (img.complete && img.naturalWidth === 0) swap(); else img.addEventListener("error", swap, { once: true });
  });
}

let teacherPage = "grading";
function teacherNav() {
  return `<div class="tabs page-tabs" role="tablist" aria-label="Teacher pages">
    <button class="tab" role="tab" data-tp="grading" aria-selected="${teacherPage === "grading"}">Grading</button>
    <button class="tab" role="tab" data-tp="analysis" aria-selected="${teacherPage === "analysis"}">Analysis</button></div>`;
}
function bindTeacherNav() {
  view.querySelectorAll("[data-tp]").forEach((b) => (b.onclick = () => { teacherPage = b.dataset.tp; renderDashboard(); }));
}

async function renderDashboard() {
  recorderCleanup?.();
  if (teacherPage === "analysis") return renderAnalysis();
  view.innerHTML = `<div class="dash"><p class="note">Loading…</p></div>`;
  let classes;
  try {
    [classes] = await Promise.all([store.listClasses(), api.passages()]);
  } catch (e) {
    view.innerHTML = `<div class="dash"><p class="error">${esc(e.message)}</p></div>`; return;
  }
  dash.className ??= classes[0] || "";
  view.innerHTML = `
  <div class="dash">
    ${teacherNav()}
    <div class="dash-head">
      <div class="grow">
        <span class="eyebrow" id="dEyebrow"></span>
        <h1 class="title" id="dTitle"></h1>
        <p class="lead" id="dSummary"></p>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" id="csvBtn">Download CSV</button>
        <label class="btn primary" style="cursor:pointer">Upload recordings<input type="file" id="upload" accept="audio/*" multiple hidden></label>
      </div>
    </div>
    <div class="filters">
      <div class="field"><label for="fClass">Class</label><select id="fClass">${classes.map((c) => `<option ${c === dash.className ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></div>
      <div class="field"><label for="fPassage">Passage</label><select id="fPassage">${passages.map((p) => `<option value="${esc(p.id)}" ${p.id === dash.passageId ? "selected" : ""}>${esc(p.title)}</option>`).join("")}</select></div>
      <div class="field"><label for="fWeek">Week</label><select id="fWeek">${weeksBack(8).map((w) => `<option value="${w}" ${w === dash.week ? "selected" : ""}>${weekLabel(w)}${w === isoWeek() ? " (this week)" : ""}</option>`).join("")}</select></div>
    </div>
    <p class="note" id="uploadNote" hidden></p>
    <div class="cols">
      <section>
        <div class="tabs" role="tablist" aria-label="Filter students" id="tabs"></div>
        <div class="tablewrap" id="table"></div>
        <p class="note">Figures in brown are outside the usual range. Students see nothing until you approve and release a result.</p>
      </section>
      <aside class="panel" id="panel"><p class="note">Select a student to listen and check the result.</p></aside>
    </div>
  </div>`;
  bindTeacherNav();
  $("#fClass").onchange = (e) => { dash.className = e.target.value; dash.selected = null; loadDash(); };
  $("#fPassage").onchange = (e) => { dash.passageId = e.target.value; dash.selected = null; loadDash(); };
  $("#fWeek").onchange = (e) => { dash.week = e.target.value; dash.selected = null; loadDash(); };
  $("#csvBtn").onclick = downloadCsv;
  $("#upload").onchange = (e) => uploadFiles([...e.target.files]).finally(() => (e.target.value = ""));
  await loadDash();
}

async function loadDash() {
  if (!$("#dEyebrow")) return;
  $("#dEyebrow").textContent = `Class ${dash.className} · ${weekLabel(dash.week)}`;
  $("#dTitle").textContent = passageTitle(dash.passageId);
  try {
    [dash.recs, dash.students] = await Promise.all([
      store.listClass(dash.className, dash.passageId, dash.week), store.listStudents(dash.className)]);
    await store.loadPhotos(dash.students);
  } catch (e) {
    if ($("#table")) $("#table").innerHTML = `<p class="error">${esc(e.message)}</p>`;
    return;
  }
  drawDash();
  autoAnalyse();
}

// Readings a student submitted but nobody got analysed (page closed, server asleep): analyse them
// one at a time, then refresh. Teachers never need to press "Analyse now" for these.
let autoRunning = false;
async function autoAnalyse() {
  if (autoRunning) return;
  const todo = dash.recs.filter((r) => !r.analysis && r.analysisStatus !== "error" && !analysing.has(r.id)
    && !analyseFailed.has(r.id) && Date.now() - r.createdAt > 90_000);
  if (!todo.length) return;
  autoRunning = true;
  for (const r of todo) { try { await analyse(r.id); } catch { /* shown with a retry button */ } }
  autoRunning = false;
  if ($("#dEyebrow")) loadDash();
}

function studentRows() {
  const byId = new Map();
  for (const s of dash.students) byId.set(s.studentId, { student: s, reads: [] });
  for (const r of dash.recs) {
    if (!byId.has(r.studentId)) byId.set(r.studentId, { student: { studentId: r.studentId, roll: r.roll, className: r.className }, reads: [] });
    byId.get(r.studentId).reads.push(r);
  }
  return [...byId.values()].map((x) => {
    x.reads.sort((a, b) => (a.readNumber - b.readNumber) || (a.createdAt - b.createdAt));
    const unchecked = x.reads.filter((r) => !r.review);
    // The row shows the newest reading still to check, otherwise the newest reading.
    const main = unchecked[unchecked.length - 1] || x.reads[x.reads.length - 1] || null;
    return { ...x, main, status: main?.analysis?.result?.status || null, approved: !!main && !unchecked.length, toCheck: unchecked.length };
  });
}

function drawDash() {
  if (!$("#table")) return;           // the teacher switched pages while data was loading
  const rows = studentRows();
  const read = rows.filter((r) => r.main);
  const toCheck = read.filter((r) => !r.approved), approved = read.filter((r) => r.approved);
  const notYet = rows.filter((r) => !r.main);
  const listen = toCheck.filter((r) => r.status === "listen").length;
  $("#dSummary").innerHTML = rows.length
    ? `${read.length} of ${rows.length} students have read. ${toCheck.length} to check${listen ? `, <strong style="color:var(--flag);font-weight:600">${listen} worth a listen first</strong>` : ""}. ${approved.length} released.`
    : "No students found for this class.";

  const tabs = [["check", `To check (${toCheck.length})`], ["approved", `Released (${approved.length})`], ["notyet", `Not yet read (${notYet.length})`]];
  $("#tabs").innerHTML = tabs.map(([k, t]) => `<button class="tab" role="tab" data-tab="${k}" aria-selected="${dash.tab === k}">${t}</button>`).join("");
  $("#tabs").querySelectorAll(".tab").forEach((b) => (b.onclick = () => { dash.tab = b.dataset.tab; drawDash(); }));

  let list = dash.tab === "notyet" ? notYet : dash.tab === "approved" ? approved : toCheck;
  list = list.sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3) || String(a.student.roll).localeCompare(String(b.student.roll)));

  if (!list.length) {
    $("#table").innerHTML = `<p class="empty">${dash.tab === "notyet" ? "Everyone has read." : dash.tab === "check" ? "Nothing left to check." : "Nothing released yet."}</p>`;
  } else {
    const hasAcc = dash.recs.some((r) => r.analysis?.features?.accuracy != null);
    $("#table").innerHTML = `<table>
      <thead><tr><th></th><th>Roll</th><th>Student ID</th><th>${hasAcc ? "Correct/min" : "Words/min"}</th>${hasAcc ? "<th>Accuracy</th>" : ""}<th>Stuck / long pauses</th><th>Expression</th><th>Tool</th><th>Teacher</th></tr></thead>
      <tbody>${list.map((r) => {
        const a = r.main?.analysis, f = a?.features, keys = new Set((a?.result?.concerns || []).map((c) => c.key));
        const tool = !r.main ? `<span class="check">Not yet read</span>`
          : !a ? `<span class="check">${r.main.analysisStatus === "error" ? "Failed" : "Analysing…"}</span>`
          : `<span class="status ${r.status}">${STATUS_TEXT[r.status] || "–"}</span>${a.result?.tier ? `<div class="check">suggests ${a.result.tier}/5</div>` : ""}`;
        const teacher = r.main?.review ? `<span class="status ${tierClass(r.main.review.level)}">${esc(tierText(r.main.review.level))}</span>` : r.main ? `<span class="check">Pending</span>` : "";
        return `<tr data-id="${esc(r.student.studentId)}" class="${dash.selected === r.student.studentId ? "sel" : ""}" tabindex="0">
          <td style="width:40px">${avatar(r.student, 32)}</td>
          <td style="color:var(--muted)">${esc(r.student.roll || "–")}</td>
          <td style="font-weight:500">${esc(r.student.studentId)}</td>
          <td class="${keys.has("pace") ? "off" : ""}">${f ? round(f.wcpm ?? f.wpm) : "–"}</td>
          ${hasAcc ? `<td class="${keys.has("accuracy") ? "off" : ""}">${f ? pct(f.accuracy) : "–"}</td>` : ""}
          <td class="${keys.has("stuck") || keys.has("pauses") ? "off" : ""}">${f ? `${f.stuck_pauses ?? "–"} / ${f.long_pauses}` : "–"}</td>
          <td class="${keys.has("expression") ? "off" : ""}">${f ? exprWord(f.pitch_sd_st) : "–"}</td>
          <td>${tool}</td><td>${teacher}</td></tr>`;
      }).join("")}</tbody></table>`;
    bindAvatarFallbacks($("#table"));
    $("#table").querySelectorAll("tbody tr").forEach((tr) => {
      const open = () => { dash.selected = tr.dataset.id; dash.reading = null; drawDash(); };
      tr.onclick = open;
      tr.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open());
    });
  }
  drawPanel(rows.find((r) => r.student.studentId === dash.selected));
}

function misreadList(f, passageId) {
  const words = (passages.find((p) => p.id === passageId)?.paragraphs || []).join(" ").split(/\s+/);
  return (f.misread || []).slice(0, 12).map((m) => {
    const w = (words[m.i] || "").replace(/[^\w'’-]/g, "");
    return m.said ? `${esc(w)} → <em>${esc(m.said)}</em>` : `${esc(w)} (skipped)`;
  }).join(", ");
}

async function drawPanel(row) {
  const panel = $("#panel");
  if (!row) { panel.innerHTML = `<p class="note">Select a student to listen and check the result.</p>`; return; }
  const head = (sub) => `<div class="panel-head">${avatar(row.student, 96)}
      <div style="display:flex;flex-direction:column;gap:4px;min-width:0"><h2>${esc(row.student.studentId)}</h2>
      <span class="note">Roll ${esc(row.student.roll || "–")}${sub}</span></div></div>`;
  if (!row.main) { panel.innerHTML = `${head("")}<p class="note">No reading recorded this week yet.</p>`; bindAvatarFallbacks(panel); return; }

  const rec = row.reads.find((r) => r.id === dash.reading) || row.main;
  const a = rec.analysis, f = a?.features, res = a?.result || {};
  const mi = f?.model_inputs || {};
  const concerns = res.concerns || [];
  const keys = new Set(concerns.map((c) => c.key));
  const c = (k) => concerns.find((x) => x.key === k)?.detail;
  const item = (key, title, detail) => `<div><dt class="${keys.has(key) ? "off" : ""}">${title}</dt><dd>${detail}</dd></div>`;
  const rv = rec.review;

  panel.innerHTML = `
    ${head(` · Reading ${rec.readNumber}${f ? ` · ${fmtTime(f.duration_s)}` : ""}${rec.trimStart != null ? ` · trimmed to ${fmtSec(rec.trimStart)}–${fmtSec(rec.trimEnd)}` : ""}${rec.retakes ? ` · ${rec.retakes} retake${rec.retakes === 1 ? "" : "s"}` : ""}`)}
    ${row.reads.length > 1 ? `<div class="tabs" role="tablist" aria-label="Reading">${row.reads.map((r) =>
      `<button class="tab" role="tab" data-r="${esc(r.id)}" aria-selected="${r.id === rec.id}">R${r.readNumber}${r.review ? " ✓" : ""}</button>`).join("")}</div>` : ""}
    <div style="display:flex;flex-direction:column;gap:10px">
      <canvas id="pwave" role="img" aria-label="Recording waveform with long pauses shaded"></canvas>
      <audio id="player" controls preload="metadata" style="width:100%"></audio>
      <span class="note">Shaded: pauses of 1 second or more</span>
    </div>
    ${!a ? `<div class="done-box"><p class="note" style="margin:0">${rec.analysisStatus === "error" ? "Analysis failed." : analysing.has(rec.id) ? "Analysing now. The free server may be waking up." : analyseFailed.has(rec.id) ? `Not analysed: ${esc(analyseFailed.get(rec.id))}` : "Not analysed yet."}</p>
        <button class="btn" id="reanalyse" style="align-self:flex-start">Analyse now</button></div>` : ""}
    ${(res.quality || []).map((q) => `<p class="error">${esc(q)}</p>`).join("")}
    ${f ? `<dl>
      ${res.tier ? `<div><dt>Tool suggests: ${esc(tierText(res.tier))}</dt><dd>${res.model_tier && res.model_tier !== res.tier ? `Raised from ${res.model_tier}/5 by the accuracy rule (accurate, well-paused reading). ` : res.probs ? `Model confidence ${Math.round(Math.max(...Object.values(res.probs)) * 100)}%. ` : ""}${res.tips?.length ? `Focus on: ${esc(res.tips.join(", "))}.` : "No obvious weak spots."}</dd></div>` : ""}
      ${mi.pause_placement != null ? item("pp", `Pause placement: ${Math.round(mi.pause_placement)}%`, `${mi.correct_pauses} pauses at punctuation, ${mi.hesitation_pauses} hesitations.`) : ""}
      ${f.accuracy != null ? item("accuracy", `Accuracy: ${pct(f.accuracy)} (${f.words_correct}/${f.words_total} words)`,
          (c("accuracy") ? esc(c("accuracy")) + " " : "") + (f.misread?.length ? `Misread or skipped: ${misreadList(f, rec.passageId)}` : "No misread words.")) : ""}
      ${f.stuck_pauses != null ? item("stuck", `Got stuck: ${f.stuck_pauses} time${f.stuck_pauses === 1 ? "" : "s"}`,
          f.stuck_words?.length ? `Before: ${esc([...new Set(f.stuck_words)].join(", "))}` : "Never stopped on a word.") : ""}
      ${f.phrasing != null ? item("phrasing", `Phrasing: ${pct(f.phrasing)} of pauses at punctuation`,
          esc(c("phrasing") || `${f.choppy_pauses} short mid-phrase pauses.`)) : ""}
      ${item("pauses", `Long pauses: ${f.long_pauses}`, esc(c("pauses") || `Longest ${f.longest_pause}s. ${Math.round(f.pause_ratio * 100)}% of reading time silent.`))}
      ${item("pace", `Pace: ${round(f.wcpm ?? f.wpm)} ${f.wcpm != null ? "words correct" : "words"}/min`, esc(c("pace") || "Within the usual range."))}
      ${item("expression", `Expression: ${exprWord(f.pitch_sd_st).toLowerCase()}`, esc(c("expression") || `Pitch spread ${f.pitch_sd_st} semitones${mi.pitch_variance != null ? ` (variance ${Math.round(mi.pitch_variance)} Hz²)` : ""}.`))}
    </dl>` : ""}
    <fieldset>
      <legend>Level for the student</legend>
      ${res.tier ? `<p class="approve-tier"><span class="status ${tierClass(res.tier)}">${esc(tierText(res.tier))}</span><span class="note">set by the assessment</span></p>`
                 : `<p class="note" style="margin:0">No level yet. Analyse the recording first.</p>`}
      <textarea id="tnote" aria-label="Comment for the student" placeholder="Comment for the student (optional; they will see this)">${esc(rv?.note || "")}</textarea>
      <div style="display:flex;align-items:center;gap:12px;margin-top:6px;flex-wrap:wrap">
        <button class="btn primary" id="approve" ${res.tier ? "" : "disabled"}>${rv ? "Update comment" : "Approve and release"}</button>
        <span class="saved" id="savedMsg" role="status">${rv ? `Released ${fmtDate(rv.approvedAt)}` : "Student sees “Pending” until you approve."}</span>
      </div>
    </fieldset>
    <div class="item-actions"><button class="btn danger" data-del="${esc(rec.id)}">Delete this recording</button></div>
    <div id="history"><p class="note">Loading progress…</p></div>`;
  bindAvatarFallbacks(panel);

  panel.querySelectorAll("[data-r]").forEach((b) => (b.onclick = () => { dash.reading = b.dataset.r; drawPanel(row); }));
  bindDeleteButtons(panel, () => rec, () => { dash.reading = null; loadDash(); });
  loadHistory(row.student.studentId);
  $("#reanalyse")?.addEventListener("click", async (e) => {
    e.target.disabled = true; e.target.textContent = "Analysing… (up to a minute)";
    try { await analyse(rec.id); await loadDash(); }
    catch (err) { e.target.textContent = `Failed: ${err.message}`; e.target.disabled = false; }
  });
  $("#approve").onclick = async () => {
    if (!res.tier) return;
    $("#approve").disabled = true;
    try {
      const review = { level: res.tier, note: $("#tnote").value.trim(), numbers: releasedNumbers(f) };
      await store.approve(rec.id, review);
      rec.review = { ...review, approvedAt: Date.now() };
      $("#savedMsg").textContent = "Released to the student.";
      setTimeout(drawDash, 800);
    } catch (e) { $("#savedMsg").textContent = `Not saved: ${e.message}`; }
    finally { $("#approve").disabled = false; }
  };

  try {
    const url = await store.audioUrl(rec);
    if (!url) throw new Error("missing");
    limitPlayback($("#player"), rec);
    $("#player").src = url;
    drawWaveform($("#pwave"), url, f?.pause_segments || [], rec);
  } catch {
    $("#player")?.replaceWith(Object.assign(document.createElement("p"), { className: "note", textContent: "Audio not available." }));
  }
}

// ---------------------------------------------------------------------------
// Teacher: Analysis page (whole class, all weeks; uses the assessment's levels)
// ---------------------------------------------------------------------------
const ana = { className: null, selected: null };

async function renderAnalysis() {
  view.innerHTML = `<div class="dash">${teacherNav()}<p class="note">Loading…</p></div>`; bindTeacherNav();
  let classes;
  try { [classes] = await Promise.all([store.listClasses(), api.passages()]); }
  catch (e) { view.innerHTML = `<div class="dash">${teacherNav()}<p class="error">${esc(e.message)}</p></div>`; bindTeacherNav(); return; }
  ana.className ??= dash.className || classes[0] || "";
  let recs, students;
  try { [recs, students] = await Promise.all([store.listClassHistory(ana.className), store.listStudents(ana.className)]); }
  catch (e) { recs = []; students = []; }

  const analysed = recs.filter((r) => r.analysis?.result?.tier)
    .sort((a, b) => a.week.localeCompare(b.week) || (a.readNumber - b.readNumber) || (a.createdAt - b.createdAt));
  const mean = (v) => { v = v.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const one = (x) => (x == null ? "–" : (Math.round(x * 10) / 10).toString());
  const byStudent = new Map(students.map((s) => [s.studentId, { student: s, reads: [] }]));
  for (const r of analysed) {
    if (!byStudent.has(r.studentId)) byStudent.set(r.studentId, { student: { studentId: r.studentId, roll: r.roll }, reads: [] });
    byStudent.get(r.studentId).reads.push(r);
  }
  const rows = [...byStudent.values()].map((x) => {
    const lv = x.reads.map((r) => r.analysis.result.tier);
    const weeks = [...new Set(x.reads.map((r) => r.week))];
    const wkLevel = (w) => mean(x.reads.filter((r) => r.week === w).map((r) => r.analysis.result.tier));
    return { ...x, n: x.reads.length, latest: lv[lv.length - 1] ?? null, avg: mean(lv),
             change: weeks.length > 1 ? wkLevel(weeks[weeks.length - 1]) - wkLevel(weeks[0]) : null,
             last: x.reads[x.reads.length - 1]?.createdAt ?? null };
  }).sort((a, b) => String(a.student.roll).localeCompare(String(b.student.roll)) || a.student.studentId.localeCompare(b.student.studentId));
  const withData = rows.filter((r) => r.n);
  const dist = [1, 2, 3, 4, 5].map((t) => withData.filter((r) => r.latest === t).length);
  const classPts = analysed.map((r) => ({ week: r.week, level: r.analysis.result.tier,
    pace: r.analysis.features?.wcpm ?? r.analysis.features?.wpm ?? null, accuracy: r.analysis.features?.accuracy ?? null }));

  view.innerHTML = `
  <div class="dash">
    ${teacherNav()}
    <div class="dash-head">
      <div class="grow">
        <span class="eyebrow">Class ${esc(ana.className)} · all weeks</span>
        <h1 class="title">Class analysis</h1>
        <p class="lead">${withData.length} of ${rows.length} students have analysed readings, ${analysed.length} reading${analysed.length === 1 ? "" : "s"} in total. Levels are the assessment's.</p>
      </div>
      <div class="filters"><div class="field"><label for="aClass">Class</label><select id="aClass">${classes.map((c) => `<option ${c === ana.className ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></div></div>
    </div>
    ${withData.length ? `
    <div class="stats">
      <div class="stat"><span class="note">Class average level</span><strong>${one(mean(withData.map((r) => r.latest)))}/5</strong><span class="note">latest reading per student</span></div>
      <div class="stat"><span class="note">Need support (1–2)</span><strong>${dist[0] + dist[1]}</strong><span class="note">students</span></div>
      <div class="stat"><span class="note">Fluent or good (4–5)</span><strong>${dist[3] + dist[4]}</strong><span class="note">students</span></div>
      <div class="stat"><span class="note">Improved since first week</span><strong>${rows.filter((r) => r.change > 0).length}</strong><span class="note">of ${rows.filter((r) => r.change != null).length} with 2+ weeks</span></div>
    </div>
    <div class="charts two">
      ${levelBars(dist)}
      ${trendChart(weeklyMeans(classPts).map((w) => ({ y: w.level, label: `${w.label} (${w.n})` })), "Class average level per week (1–5)", { lo: 1, hi: 5, step: 1 })
        || `<figure class="chart" style="margin:0"><figcaption class="note">Class average level per week</figcaption><p class="note">Appears once there are readings from two different weeks.</p></figure>`}
    </div>
    <div class="cols">
      <section>
        <h2 class="section-title">Students</h2>
        <div class="tablewrap"><table>
          <thead><tr><th>Roll</th><th>Student ID</th><th>Readings</th><th>Latest level</th><th>Average</th><th>Change since first week</th><th>Last reading</th></tr></thead>
          <tbody>${rows.map((r) => `<tr data-sid="${esc(r.student.studentId)}" class="${ana.selected === r.student.studentId ? "sel" : ""}" tabindex="0">
            <td style="color:var(--muted)">${esc(r.student.roll || "–")}</td><td style="font-weight:500">${esc(r.student.studentId)}</td>
            <td>${r.n}</td>
            <td>${r.latest ? `<span class="status ${tierClass(r.latest)}">${esc(tierText(r.latest))}</span>` : `<span class="check">No readings</span>`}</td>
            <td>${r.avg == null ? "–" : one(r.avg)}</td>
            <td class="${r.change < 0 ? "off" : ""}">${r.change == null ? "–" : `${r.change > 0 ? "+" : r.change < 0 ? "−" : "±"}${one(Math.abs(r.change))}`}</td>
            <td class="check">${r.last ? fmtDate(r.last) : "–"}</td></tr>`).join("")}</tbody></table></div>
      </section>
      <aside class="panel" id="anaPanel"><p class="note">Select a student to see their progress.</p></aside>
    </div>` : `<p class="empty">No analysed readings for this class yet.</p>`}
  </div>`;
  bindTeacherNav();
  $("#aClass").onchange = (e) => { ana.className = e.target.value; ana.selected = null; renderAnalysis(); };
  const show = (sid) => {
    ana.selected = sid;
    view.querySelectorAll("tr[data-sid]").forEach((tr) => tr.classList.toggle("sel", tr.dataset.sid === sid));
    const r = rows.find((x) => x.student.studentId === sid);
    $("#anaPanel").innerHTML = `<h2>${esc(sid)}</h2>` + progressSection(r.reads.map((x) => ({ week: x.week, level: x.analysis.result.tier,
      pace: x.analysis.features?.wcpm ?? x.analysis.features?.wpm ?? null, accuracy: x.analysis.features?.accuracy ?? null })),
      { paceTitle: "Words correct / min", empty: "No analysed readings yet.", compact: true });
  };
  view.querySelectorAll("tr[data-sid]").forEach((tr) => {
    tr.onclick = () => show(tr.dataset.sid);
    tr.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), show(tr.dataset.sid));
  });
  if (ana.selected && rows.some((r) => r.student.studentId === ana.selected)) show(ana.selected);
}

function weeklyMeans(points) {
  const mean = (v) => { v = v.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const weeks = [...new Set(points.map((p) => p.week))].sort();
  return weeks.map((w) => { const it = points.filter((p) => p.week === w);
    return { label: weekLabel(w), n: it.length, level: mean(it.map((p) => p.level)) }; });
}

// How many students are at each level (latest reading). One hue; counts labelled on the bars.
function levelBars(counts) {
  const W = 680, H = 200, L = 16, R = 16, T = 22, B = 40, max = Math.max(1, ...counts);
  const bw = (W - L - R) / 5, gap = 14;
  return `<figure class="chart" style="margin:0">
    <figcaption class="note" style="margin-bottom:6px">Students at each level (latest reading)</figcaption>
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Students per level: ${counts.map((c, i) => `${i + 1}: ${c}`).join(", ")}">
      <line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="#DCD8CF"/>
      ${counts.map((c, i) => {
        const h = (c / max) * (H - T - B), x = L + i * bw + gap / 2, y = H - B - h;
        return `<g><rect x="${x}" y="${y}" width="${bw - gap}" height="${Math.max(h, 0)}" rx="4" fill="#1E3A5F"><title>${TIER_NAMES[i + 1]}: ${c} student${c === 1 ? "" : "s"}</title></rect>
          <text x="${x + (bw - gap) / 2}" y="${y - 6}" text-anchor="middle" font-size="13" font-weight="600" fill="#1F2430">${c}</text>
          <text x="${x + (bw - gap) / 2}" y="${H - B + 16}" text-anchor="middle" font-size="12" fill="#5E6470">${i + 1}</text>
          <text x="${x + (bw - gap) / 2}" y="${H - B + 31}" text-anchor="middle" font-size="11" fill="#5E6470">${TIER_NAMES[i + 1]}</text></g>`;
      }).join("")}
    </svg></figure>`;
}

// Teacher: a student's progress across all weeks and passages (the tool's levels, approved or not).
async function loadHistory(studentId) {
  const box = $("#history");
  let recs;
  try { recs = await store.listStudentHistory(studentId); }
  catch (e) { if (box) box.innerHTML = `<p class="note">Progress unavailable: ${esc(e.message)}</p>`; return; }
  if (!box?.isConnected || dash.selected !== studentId) return;
  recs.sort((a, b) => a.week.localeCompare(b.week) || (a.readNumber - b.readNumber));
  const pts = recs.filter((r) => r.analysis?.result?.tier).map((r) => ({
    week: r.week, level: r.analysis.result.tier,
    pace: r.analysis.features?.wcpm ?? r.analysis.features?.wpm ?? null, accuracy: r.analysis.features?.accuracy ?? null }));
  box.innerHTML = progressSection(pts, { paceTitle: "Words correct / min", empty: "No analysed readings yet.", compact: true });
}

async function drawWaveform(canvas, url, pauses, rec = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  let buf;
  try {
    const ac = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 8000);
    buf = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer());
  } catch { return; }
  const data = buf.getChannelData(0), dur = buf.duration;
  ctx.fillStyle = "#ECEEF2";               // parts the student trimmed off
  if (rec.trimStart) ctx.fillRect(0, 0, (rec.trimStart / dur) * w, h);
  if (rec.trimEnd != null) ctx.fillRect((rec.trimEnd / dur) * w, 0, w, h);
  ctx.fillStyle = "#F3E3D3";
  for (const { start: a, end: b } of pauses) ctx.fillRect((a / dur) * w, 0, Math.max(2, ((b - a) / dur) * w), h);
  const step = Math.max(1, Math.floor(data.length / w));
  let peak = 0; for (let i = 0; i < data.length; i += 7) peak = Math.max(peak, Math.abs(data[i]));
  ctx.fillStyle = "#1E3A5F";
  for (let x = 0; x < w; x++) {
    let mx = 0;
    for (let i = x * step; i < (x + 1) * step && i < data.length; i++) mx = Math.max(mx, Math.abs(data[i]));
    const bh = Math.max(1, (mx / (peak || 1)) * (h - 4));
    ctx.fillRect(x, (h - bh) / 2, 1, bh);
  }
}

function downloadCsv() {
  const F = ["wpm", "pause_ratio", "long_pauses", "longest_pause", "pitch_sd_st", "accuracy", "wcpm", "skipped",
             "substituted", "repetitions", "phrasing", "choppy_pauses", "stuck_pauses", "run_on_stops"];
  const M = ["wpm", "accuracy", "pause_placement", "pitch_variance"];   // the 1–5 model's inputs (prefixed m_)
  const cols = ["student_id", "class", "roll", "passage_id", "week", "read_number", ...F, ...M.map((k) => `m_${k}`), "tool_status", "tool_tier", "teacher_level", "teacher_note", "retakes", "trim_start", "trim_end"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [cols.join(",")].concat(dash.recs.map((r) => [
    r.studentId, r.className, r.roll, r.passageId, r.week, r.readNumber,
    ...F.map((k) => r.analysis?.features?.[k]), ...M.map((k) => r.analysis?.features?.model_inputs?.[k]),
    r.analysis?.result?.status, r.analysis?.result?.tier, r.review?.level, r.review?.note, r.retakes, r.trimStart, r.trimEnd].map(q).join(",")));
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" })),
    download: `readaloud_${dash.className}_${dash.passageId}_${dash.week}.csv`,
  });
  a.click();
}

// Files named like DGI-2026-0147_1.mp3 (student ID, underscore, reading number).
async function uploadFiles(files) {
  const note = $("#uploadNote");
  note.hidden = false;
  const byId = new Map(dash.students.map((s) => [s.studentId.toLowerCase(), s]));
  let ok = 0; const skipped = []; const added = [];
  for (const [i, file] of files.entries()) {
    note.textContent = `Saving ${i + 1} of ${files.length}: ${file.name}…`;
    const m = file.name.match(/^(.+?)[_ -](\d{1,2})\.[^.]+$/) || file.name.match(/^(.+?)\.[^.]+$/);
    const student = m && byId.get(m[1].toLowerCase());
    if (!student) { skipped.push(file.name); continue; }
    try {
      const fit = await fitAudio(file, file.name, (file.name.split(".").pop() || "webm").toLowerCase());
      added.push(await store.addRecording({ ...fit, owner: student, passageId: dash.passageId, week: dash.week, readNumber: Number(m[2] || 1) }));
      ok++;
    } catch (e) { skipped.push(`${file.name} (${e.message})`); }
  }
  for (const [i, id] of added.entries()) {
    note.textContent = `Analysing ${i + 1} of ${added.length}…`;
    try { await analyse(id); } catch { /* shown as "Failed" with an Analyse now button */ }
  }
  note.textContent = `Added ${ok} recording${ok === 1 ? "" : "s"}.` +
    (skipped.length ? ` Skipped ${skipped.length}: ${skipped.join(", ")}. Name files like DGI-2026-0147_1.mp3, using IDs from class ${dash.className}.` : "");
  await loadDash();
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
$("#signout").onclick = async () => { recorderCleanup?.(); await store.signOut(); me = null; studentTab = "read"; route(); };

(async () => {
  try {
    store = await createStore();
  } catch (e) {
    window.showFatal?.(`Could not start: ${e.message}`); return;
  }
  let first = true;
  store.onUser((user, err) => {
    me = user;
    if (err) { renderLogin(err.message); return; }
    if (first || !user) { first = false; route(); }
  });
})();
