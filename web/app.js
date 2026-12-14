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
  async analyze(blob, filename, passageId) {
    const fd = new FormData();
    fd.append("audio", blob, filename);
    fd.append("passage_id", passageId);
    const token = await store.getToken();
    const r = await fetch(`${CONFIG.API_URL}/analyze`, {
      method: "POST", body: fd, headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.detail || `Analysis failed (${r.status}).`);
    return body;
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

// A recording that couldn't be analysed is still saved, marked for a listen.
const failedAnalysis = (msg) => ({ features: null, result: { status: "unsure", p_listen: null, concerns: [], quality: [msg], source: "error" } });

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------
function setHeader() {
  $("#school").textContent = CONFIG.SCHOOL_NAME;
  $("#who").textContent = me ? (me.role === "student" ? `${me.studentId} · Class ${me.className}` : `${me.name || "Teacher"}`) : "";
  $("#signout").hidden = !me;
  const b = $("#banner");
  b.hidden = store.mode !== "demo";
  b.firstElementChild.textContent = "Demo mode: data stays in this browser. Add your Firebase settings in config.js to go live.";
}

function route() {
  setHeader();
  if (!me) return renderLogin();
  if (me.role === "teacher") return renderDashboard();
  return renderRead();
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
  </div>`;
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
// Student: read and record
// ---------------------------------------------------------------------------
let recorderCleanup = null;

async function renderRead(flash = "") {
  recorderCleanup?.();
  view.innerHTML = `<div class="read"><p class="note">Loading…</p></div>`;
  let passage, mine;
  const week = isoWeek();
  try {
    passage = (await api.passages()).find((p) => p.id === CONFIG.CURRENT_PASSAGE_ID);
    mine = await store.listMine(me.uid, passage.id, week);
  } catch (e) {
    view.innerHTML = `<div class="read"><p class="error">${esc(e.message)} Check your internet and try again.</p></div>`;
    return;
  }
  const done = mine.length;
  const readNumber = Math.min(done + 1, 2);
  const last = mine[mine.length - 1];
  const opensAt = last ? last.createdAt + CONFIG.READ_BREAK_MINUTES * 60000 : 0;
  const waiting = done === 1 && Date.now() < opensAt;

  const header = `
    <div style="display:flex;flex-direction:column;gap:10px">
      <span class="eyebrow">${weekLabel(week)} · Reading ${readNumber} of 2</span>
      <h1 class="title">${esc(passage.title)}</h1>
      <p class="lead" style="font-size:15px">Read the passage aloud once, clearly and at your normal pace. If you make a mistake, keep going.</p>
    </div>`;
  const text = `<article class="passage">${passage.paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}</article>`;

  if (done >= 2) {
    view.innerHTML = `<div class="read">${header.replace(`Reading ${readNumber} of 2`, "Both readings done")}
      <div class="done-box"><strong>Thank you. Both readings are saved for this week.</strong>
      <p class="note">Your teacher will listen and give you feedback in class.</p></div></div>`;
    return;
  }

  view.innerHTML = `<div class="read">${header}
    ${flash ? `<div class="done-box"><strong>${esc(flash)}</strong></div>` : ""}
    ${text}
    <div class="recorder">
      <span class="rec-state" id="recState"><span class="dot" aria-hidden="true"></span><span id="recLabel">Ready</span></span>
      <span class="timer" id="timer" aria-label="Time recorded">0:00</span>
      <canvas class="wave" id="wave" aria-hidden="true"></canvas>
      <button class="btn primary" id="recBtn" ${waiting ? "disabled" : ""}>Start reading</button>
    </div>
    <p class="note" id="recNote">${waiting
      ? `Reading 2 opens at ${new Date(opensAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Take a short break.`
      : readNumber === 1 ? "Reading 2 opens after a short break." : "This is your second reading."}</p>
  </div>`;

  if (waiting) {
    const t = setTimeout(() => renderRead(), opensAt - Date.now() + 500);
    recorderCleanup = () => clearTimeout(t);
  }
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
    // Auto-scale to the loudest level so far, so quiet voices still show.
    const peak = Math.max(0.02, ...levels.slice(-600));
    for (let i = 0; i < bars; i++) {
      const lv = levels[levels.length - bars + i];
      const bh = lv === undefined ? 4 : Math.max(4, Math.min(h, (lv / peak) * h * 0.95));
      ctx.fillStyle = lv === undefined ? "#D5DAE2" : "#1E3A5F";
      ctx.beginPath();
      ctx.roundRect(i * 6, (h - bh) / 2, 3, bh, 1.5);
      ctx.fill();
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
    raf = setTimeout(() => requestAnimationFrame(tick), 60);   // ~one bar per 80 ms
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
    note.textContent = "Checking your recording…";
    let analysis;
    try { analysis = await api.analyze(blob, `reading.${ext}`, passage.id); }
    catch (e) { analysis = failedAnalysis(`Could not analyse: ${e.message}`); }
    try {
      note.textContent = "Saving…";
      const fit = await fitAudio(blob, `reading.${ext}`, ext);
      await store.addRecording({ ...fit, owner: me, passageId: passage.id, week, readNumber, analysis });
      renderRead(readNumber === 1 ? "Reading 1 saved. Well done." : "");
    } catch (e) {
      note.textContent = `Could not save: ${e.message}. Please tell your teacher.`;
      label.textContent = "Not saved"; btn.textContent = "Try again"; btn.disabled = false;
      btn.onclick = () => save();
    }
  }

  btn.addEventListener("click", () => (live ? stop() : start()));
  const onResize = () => draw();
  window.addEventListener("resize", onResize);
  recorderCleanup = () => {
    window.removeEventListener("resize", onResize);
    if (live) { live = false; clearTimeout(raf); mediaRec?.stop(); stream?.getTracks().forEach((t) => t.stop()); audioCtx?.close(); }
  };
}

// ---------------------------------------------------------------------------
// Teacher dashboard
// ---------------------------------------------------------------------------
const dash = { className: null, passageId: CONFIG.CURRENT_PASSAGE_ID, week: isoWeek(), tab: "listen", selected: null, reading: 1, recs: [], students: [] };
const ORDER = { listen: 0, unsure: 1, ok: 2 };
const STATUS_TEXT = { listen: "Worth a listen", unsure: "Unsure", ok: "On track" };
const exprWord = (st) => (st == null ? "–" : st < 1.7 ? "Flat" : st < 2.5 ? "Moderate" : "Expressive");

function weeksBack(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(isoWeek(new Date(Date.now() - i * 7 * 86400000)));
  return out;
}

async function renderDashboard() {
  recorderCleanup?.();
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
        <p class="note">Figures in brown are outside the usual range. Results use Reading 1, the first (unpractised) reading.</p>
      </section>
      <aside class="panel" id="panel"><p class="note">Select a student to listen and check the result.</p></aside>
    </div>
  </div>`;
  $("#fClass").onchange = (e) => { dash.className = e.target.value; dash.selected = null; loadDash(); };
  $("#fPassage").onchange = (e) => { dash.passageId = e.target.value; dash.selected = null; loadDash(); };
  $("#fWeek").onchange = (e) => { dash.week = e.target.value; dash.selected = null; loadDash(); };
  $("#csvBtn").onclick = downloadCsv;
  $("#upload").onchange = (e) => uploadFiles([...e.target.files]).finally(() => (e.target.value = ""));
  await loadDash();
}

async function loadDash() {
  const passage = passages.find((p) => p.id === dash.passageId);
  $("#dEyebrow").textContent = `Class ${dash.className} · ${weekLabel(dash.week)}`;
  $("#dTitle").textContent = passage?.title || "";
  try {
    [dash.recs, dash.students] = await Promise.all([
      store.listClass(dash.className, dash.passageId, dash.week), store.listStudents(dash.className)]);
  } catch (e) {
    $("#table").innerHTML = `<p class="error">${esc(e.message)}</p>`; return;
  }
  drawDash();
}

function studentRows() {
  const byId = new Map();
  for (const s of dash.students) byId.set(s.studentId, { student: s, reads: {} });
  for (const r of dash.recs) {
    if (!byId.has(r.studentId)) byId.set(r.studentId, { student: { studentId: r.studentId, roll: r.roll, className: r.className }, reads: {} });
    byId.get(r.studentId).reads[r.readNumber] = r;          // latest wins
  }
  return [...byId.values()].map((x) => {
    const main = x.reads[1] || x.reads[2] || null;
    return { ...x, main, status: main?.result?.status || null };
  });
}

function drawDash() {
  const rows = studentRows();
  const read = rows.filter((r) => r.main);
  const count = (s) => read.filter((r) => r.status === s).length;
  const notYet = rows.filter((r) => !r.main);
  $("#dSummary").innerHTML = rows.length
    ? `${read.length} of ${rows.length} students have read. <strong style="color:var(--flag);font-weight:600">${count("listen")} ${count("listen") === 1 ? "is" : "are"} worth a listen</strong>, and the system was unsure about ${count("unsure")}.`
    : "No students found for this class.";

  const tabs = [["listen", `Listen first (${count("listen")})`], ["unsure", `Unsure (${count("unsure")})`],
                ["all", `All (${read.length})`], ["notyet", `Not yet read (${notYet.length})`]];
  $("#tabs").innerHTML = tabs.map(([k, t]) => `<button class="tab" role="tab" data-tab="${k}" aria-selected="${dash.tab === k}">${t}</button>`).join("");
  $("#tabs").querySelectorAll(".tab").forEach((b) => (b.onclick = () => { dash.tab = b.dataset.tab; drawDash(); }));

  let list = dash.tab === "notyet" ? notYet : dash.tab === "all" ? read : read.filter((r) => r.status === dash.tab);
  list = list.sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3) || String(a.student.roll).localeCompare(String(b.student.roll)));

  if (!list.length) {
    $("#table").innerHTML = `<p class="empty">${dash.tab === "notyet" ? "Everyone has read." : "Nobody in this list."}</p>`;
  } else {
    $("#table").innerHTML = `<table>
      <thead><tr><th>Roll</th><th>Student ID</th><th>Words/min</th><th>Long pauses</th><th>Expression</th><th>Result</th><th>Checked</th></tr></thead>
      <tbody>${list.map((r) => {
        const f = r.main?.features, keys = new Set((r.main?.result?.concerns || []).map((c) => c.key));
        const check = r.main?.teacherLabel == null ? "" : r.main.teacherLabel === 1 ? "Needs support" : "Reads fine";
        return `<tr data-id="${esc(r.student.studentId)}" class="${dash.selected === r.student.studentId ? "sel" : ""}" tabindex="0">
          <td style="color:var(--muted)">${esc(r.student.roll || "–")}</td>
          <td style="font-weight:500">${esc(r.student.studentId)}</td>
          <td class="${keys.has("pace") ? "off" : ""}">${f ? Math.round(f.wpm) : "–"}</td>
          <td class="${keys.has("pauses") ? "off" : ""}">${f ? f.long_pauses : "–"}</td>
          <td class="${keys.has("expression") ? "off" : ""}">${f ? exprWord(f.pitch_sd_st) : "–"}</td>
          <td>${r.status ? `<span class="status ${r.status}">${STATUS_TEXT[r.status]}</span>` : `<span class="check">Not yet read</span>`}</td>
          <td class="check">${esc(check)}</td></tr>`;
      }).join("")}</tbody></table>`;
    $("#table").querySelectorAll("tbody tr").forEach((tr) => {
      const open = () => { dash.selected = tr.dataset.id; dash.reading = 1; drawDash(); };
      tr.onclick = open;
      tr.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open());
    });
  }
  drawPanel(rows.find((r) => r.student.studentId === dash.selected));
}

async function drawPanel(row) {
  const panel = $("#panel");
  if (!row) { panel.innerHTML = `<p class="note">Select a student to listen and check the result.</p>`; return; }
  if (!row.main) { panel.innerHTML = `<h2>${esc(row.student.studentId)}</h2><p class="note">No reading recorded this week yet.</p>`; return; }
  const rec = row.reads[dash.reading] || row.main;
  const f = rec.features, res = rec.result || {};
  const concerns = res.concerns || [];
  const keys = new Set(concerns.map((c) => c.key));
  const item = (key, title, detail) => `<div><dt class="${keys.has(key) ? "off" : ""}">${esc(title)}</dt><dd>${esc(detail)}</dd></div>`;
  const c = (k) => concerns.find((x) => x.key === k);

  panel.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:4px">
      <span class="note">Roll ${esc(row.student.roll || "–")} · Reading ${rec.readNumber}${f ? ` · ${fmtTime(f.duration_s)}` : ""}</span>
      <h2>${esc(row.student.studentId)}</h2>
      ${res.status ? `<span class="status ${res.status}">${STATUS_TEXT[res.status]}</span>` : ""}
    </div>
    ${row.reads[1] && row.reads[2] ? `<div class="tabs" role="tablist" aria-label="Reading">${[1, 2].map((n) =>
      `<button class="tab" role="tab" data-r="${n}" aria-selected="${rec.readNumber === n}">Reading ${n}</button>`).join("")}</div>` : ""}
    <div style="display:flex;flex-direction:column;gap:10px">
      <canvas id="pwave" role="img" aria-label="Recording waveform with long pauses shaded"></canvas>
      <audio id="player" controls preload="metadata" style="width:100%"></audio>
      <span class="note">Shaded: pauses of 1 second or more</span>
    </div>
    ${(res.quality || []).map((q) => `<p class="error">${esc(q)}</p>`).join("")}
    ${f ? `<dl>
      ${item("pauses", `Hesitation: ${f.long_pauses} long pause${f.long_pauses === 1 ? "" : "s"}`, c("pauses")?.detail || `Longest pause ${f.longest_pause}s. ${Math.round(f.pause_ratio * 100)}% of reading time silent.`)}
      ${item("pace", `Pace: ${Math.round(f.wpm)} words/min`, c("pace")?.detail || "Within the usual range.")}
      ${item("expression", `Expression: ${exprWord(f.pitch_sd_st).toLowerCase()}`, c("expression")?.detail || `Pitch spread ${f.pitch_sd_st} semitones.`)}
    </dl>` : ""}
    <fieldset>
      <legend>After listening, does this student need reading support?</legend>
      <label class="radio"><input type="radio" name="lbl" value="1" ${rec.teacherLabel === 1 ? "checked" : ""}>Yes, needs support</label>
      <label class="radio"><input type="radio" name="lbl" value="0" ${rec.teacherLabel === 0 ? "checked" : ""}>No, reads fine</label>
      <textarea id="tnote" aria-label="Note" placeholder="Note (optional)">${esc(rec.teacherNote || "")}</textarea>
      <div style="display:flex;align-items:center;gap:12px;margin-top:6px">
        <button class="btn primary" id="saveCheck">Save check</button><span class="saved" id="savedMsg" role="status"></span>
      </div>
    </fieldset>`;

  panel.querySelectorAll("[data-r]").forEach((b) => (b.onclick = () => { dash.reading = Number(b.dataset.r); drawPanel(row); }));
  $("#saveCheck").onclick = async () => {
    const v = panel.querySelector("input[name=lbl]:checked");
    if (!v) { $("#savedMsg").textContent = "Choose Yes or No first."; return; }
    $("#saveCheck").disabled = true;
    try {
      await store.saveCheck(rec.id, Number(v.value), $("#tnote").value.trim());
      rec.teacherLabel = Number(v.value); rec.teacherNote = $("#tnote").value.trim();
      $("#savedMsg").textContent = "Saved";
      setTimeout(drawDash, 700);
    } catch (e) { $("#savedMsg").textContent = `Not saved: ${e.message}`; }
    finally { $("#saveCheck").disabled = false; }
  };

  try {
    const url = await store.audioUrl(rec);
    if (!url) throw new Error("missing");
    $("#player").src = url;
    drawWaveform($("#pwave"), url, f?.pause_segments || []);
  } catch {
    $("#player").replaceWith(Object.assign(document.createElement("p"), { className: "note", textContent: "Audio not available." }));
  }
}

async function drawWaveform(canvas, url, pauses) {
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
  const cols = ["student_id", "class", "roll", "passage_id", "week", "read_number", "wpm", "pause_ratio", "long_pauses",
                "longest_pause", "pitch_sd_st", "tool_status", "teacher_label", "teacher_note"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [cols.join(",")].concat(dash.recs.map((r) => [
    r.studentId, r.className, r.roll, r.passageId, r.week, r.readNumber,
    r.features?.wpm, r.features?.pause_ratio, r.features?.long_pauses, r.features?.longest_pause, r.features?.pitch_sd_st,
    r.result?.status, r.teacherLabel, r.teacherNote].map(q).join(",")));
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" })),
    download: `readaloud_${dash.className}_${dash.week}.csv`,
  });
  a.click();
}

// Files named like DGI-2026-0147_1.mp3 (student ID, underscore, reading number).
async function uploadFiles(files) {
  const note = $("#uploadNote");
  note.hidden = false;
  const byId = new Map(dash.students.map((s) => [s.studentId.toLowerCase(), s]));
  let ok = 0; const skipped = [];
  for (const [i, file] of files.entries()) {
    note.textContent = `Analysing ${i + 1} of ${files.length}: ${file.name}…`;
    const m = file.name.match(/^(.+?)[_ -]([12])\.[^.]+$/) || file.name.match(/^(.+?)\.[^.]+$/);
    const student = m && byId.get(m[1].toLowerCase());
    if (!student) { skipped.push(file.name); continue; }
    const readNumber = Number(m[2] || 1);
    let analysis;
    try { analysis = await api.analyze(file, file.name, dash.passageId); }
    catch (e) { analysis = failedAnalysis(`Could not analyse: ${e.message}`); }
    try {
      const fit = await fitAudio(file, file.name, (file.name.split(".").pop() || "webm").toLowerCase());
      await store.addRecording({ ...fit, owner: student,
                                 passageId: dash.passageId, week: dash.week, readNumber, analysis });
      ok++;
    } catch (e) { skipped.push(`${file.name} (${e.message})`); }
  }
  note.textContent = `Added ${ok} recording${ok === 1 ? "" : "s"}.` +
    (skipped.length ? ` Skipped ${skipped.length}: ${skipped.join(", ")}. Name files like DGI-2026-0147_1.mp3, using IDs from class ${dash.className}.` : "");
  await loadDash();
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
$("#signout").onclick = async () => { recorderCleanup?.(); await store.signOut(); me = null; route(); };

(async () => {
  try {
    store = await createStore();
  } catch (e) {
    view.innerHTML = `<div class="read"><p class="error">Could not start: ${esc(e.message)}</p></div>`; return;
  }
  let first = true;
  store.onUser((user, err) => {
    me = user;
    if (err) { renderLogin(err.message); return; }
    if (first || !user) { first = false; route(); }
  });
})();
