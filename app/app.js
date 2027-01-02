/* Trim Bench — app shell: editor, song list, sound settings, playback, YouTube, export. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const TS = window.TBSplit, TD = window.TBDemo, TE = window.TBEncode, D = window.TBDsp, TF = window.TBFormats, TM = window.TBMix;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const MIN_SONG = 0.5, MIN_SPAN = 0.1, LANE = 22, RULER = 22, HEAR = 6;

  /* ================================================================ format */
  function fmt(t, dec = 3) {
    if (!isFinite(t) || t < 0) t = 0;
    const p = Math.pow(10, dec);
    t = Math.round(t * p) / p;
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60;
    const ss = (s < 10 ? "0" : "") + s.toFixed(dec);
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }
  function fmtShort(t) {
    t = Math.max(0, Math.round(t));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  }
  function parseTime(str) {
    str = String(str).trim().replace(",", ".");
    if (!str) return null;
    const parts = str.split(":");
    let v = 0;
    for (const p of parts) {
      const n = parseFloat(p);
      if (isNaN(n) || n < 0) return null;
      v = v * 60 + n;
    }
    return v;
  }
  const safeName = (s, fb) => (String(s || "").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 120) || fb);
  const pad2 = (n) => String(n).padStart(2, "0");

  /* ================================================================= prefs */
  const PREFS = Object.assign({ theme: "dark", format: "mp3-192", fade: "0.005", minLen: "45", sens: 0.5, snap: true, panelH: 300 },
    (() => { try { return JSON.parse(localStorage.getItem("trimbench.prefs") || "{}"); } catch (e) { return {}; } })());
  const savePrefs = () => { try { localStorage.setItem("trimbench.prefs", JSON.stringify(PREFS)); return true; } catch (e) { return false; } };

  /* ================================================================ helper */
  const helper = { token: (document.querySelector('meta[name="trim-bench-helper"]') || {}).content || "", on: false, status: null };
  helper.on = !!helper.token && /^https?:$/.test(location.protocol);
  $("app").classList.toggle("offline", !helper.on);
  $("urlForm").hidden = !helper.on;
  $("offlineHelp").hidden = helper.on;
  $("offlineHelp").onclick = () => showYtDialog("standalone");
  const CLIENT = Math.random().toString(36).slice(2, 12);

  async function api(path, opt = {}) {
    const headers = { "X-TB-Token": helper.token };
    let body = opt.body;
    if (opt.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opt.json); }
    const r = await fetch(path, { method: opt.method || (body !== undefined ? "POST" : "GET"), headers, body });
    if (opt.raw) {
      if (!r.ok) { let m = "HTTP " + r.status; try { m = (await r.json()).error || m; } catch (e) { /* not json */ } throw new Error(m); }
      return r;
    }
    if (r.status === 403) {
      // the helper was restarted while this window stayed open, so its key changed
      status("Lost touch with the Trim Bench helper. Press Ctrl+R to reconnect; your work is saved in History.", "warn");
    }
    let data = {};
    try { data = await r.json(); } catch (e) { /* empty */ }
    if (!r.ok || data.error) throw new Error(data.error || "HTTP " + r.status);
    return data;
  }

  async function pollJob(id, onUpdate, isCancelled) {
    let cancelSent = false;
    for (;;) {
      await sleep(350);
      if (isCancelled && isCancelled() && !cancelSent) { cancelSent = true; api(`/api/job/${id}/cancel`, { json: {} }).catch(() => {}); }
      const j = await api("/api/job/" + id);
      if (onUpdate) onUpdate(j);
      if (j.state !== "running") return j;
    }
  }

  async function refreshHelper() {
    const el = $("statusHelper");
    if (!helper.on) {
      el.className = "helper";
      el.textContent = "Offline mode";
      el.title = "Everything works without internet. YouTube links need the Trim Bench helper, which runs when Python is installed.";
      return;
    }
    try {
      helper.status = await api("/api/status");
      const y = helper.status.ytdlp;
      el.className = "helper " + (y ? "on" : "warn");
      el.textContent = y ? "YouTube ready" : "YouTube not set up";
      el.title = y ? `yt-dlp ${y.version || ""}${helper.status.js_runtime ? " · JS runtime: " + helper.status.js_runtime : ""}` : "Paste a link to set it up";
    } catch (e) {
      el.className = "helper warn";
      el.textContent = "Helper not responding";
    }
    syncExport();
  }

  /* ================================================================= state */
  // Sound settings for the whole recording: match = make every song equally loud, xf = crossfade in seconds,
  // cut.fx = sound of the result in "Cut out", noise = { a, b } stretch marked as nothing but noise.
  // Each song and section can carry its own fx too, holding only what's been changed:
  //   gain (dB), fi, fo: fade in and out (seconds; a missing fade follows Edges in Export)
  //   bass, mid, high, drums, bline: the bass line (dB), speed (1 = as recorded), pitch (semitones)
  //   nr: noise cleanup (0-100), hum (50 or 60 Hz), sil: shorten silences longer than this (seconds)
  function noSound() { return { match: false, xf: 0, cut: {}, noise: null }; }
  const S = {
    buf: null, chans: [], prep: null, feat: null, src: null, blob: null,
    mode: "split", tab: "split", // the tab on screen: split, trim or mix; and the one the recording was last in
    trimMode: "keep", sections: [{ a: 0, b: 0 }], secIdx: 0,
    songs: [], active: null, nextId: 1,
    sound: noSound(), loud: new Map(), noises: new Map(),
    view: { t0: 0, t1: 1 }, playhead: 0, hoverT: null,
    dirty: false, exporting: false,
    projectId: null, projectCreated: 0, projectExported: 0, projectAudio: null, pendingRestore: null,
  };
  // The third tab works on a mix (mixview.js), with a timeline of its own and whether or not a recording is open.
  const mixing = () => S.mode === "mix";
  const recDur = () => (S.buf ? S.buf.duration : 0);     // the open recording
  const dur = () => (mixing() ? MX.span() : recDur());   // the timeline on screen
  const isOpen = () => (mixing() ? MX.isOpen() : !!S.buf); // is there anything on it?
  const songIdx = (id) => S.songs.findIndex((s) => s.id === id);
  const activeSong = () => S.songs.find((s) => s.id === S.active) || null;
  const songAt = (t) => S.songs.find((s) => t >= s.start && t < s.end) || null;
  function newSong(start, end, title) {
    return { id: S.nextId++, start, end, title: title || "", auto: !title, on: false };
  }
  // A song's checkbox (s.on) picks it for Merge, Join, Remove and Export. Songs start unchecked;
  // with nothing checked, Export takes every song.
  const checkedSongs = () => S.songs.filter((s) => s.on);
  const exportSongs = () => { const c = checkedSongs(); return c.length ? c : S.songs; };
  function tidy() {
    S.songs.sort((a, b) => a.start - b.start);
    let n = 0;
    for (const s of S.songs) { n++; if (s.auto || !s.title) { s.auto = true; s.title = "Track " + pad2(n); } }
    if (S.active != null && songIdx(S.active) < 0) S.active = S.songs.length ? S.songs[0].id : null;
  }

  /* ------------------------------------------------------------ undo/redo */
  const hist = { undo: [], redo: [] };
  const recSnapshot = () => JSON.stringify({ songs: S.songs, sections: S.sections, secIdx: S.secIdx, active: S.active, trimMode: S.trimMode, sound: S.sound });
  const snapshot = () => (mixing() ? MX.snapshot() : recSnapshot());
  function record(before) {
    hist.undo.push(before || snapshot());
    if (hist.undo.length > 300) hist.undo.shift();
    hist.redo.length = 0;
    S.dirty = true;
    updUndo();
  }
  function restore(json) {
    if (mixing()) { MX.restore(json); changed(); playAgain(); return; }
    const o = JSON.parse(json);
    S.songs = o.songs; S.sections = o.sections; S.secIdx = o.secIdx || 0; S.active = o.active; S.trimMode = o.trimMode;
    S.sound = Object.assign(noSound(), o.sound);
    for (const s of S.songs) S.nextId = Math.max(S.nextId, s.id + 1);
    changed();
  }
  function undo() { if (!hist.undo.length) return; hist.redo.push(snapshot()); restore(hist.undo.pop()); updUndo(); status("Undone"); }
  function redo() { if (!hist.redo.length) return; hist.undo.push(snapshot()); restore(hist.redo.pop()); updUndo(); status("Redone"); }
  function updUndo() { $("btnUndo").disabled = !hist.undo.length; $("btnRedo").disabled = !hist.redo.length; }

  /* ---------------------------------------------- the recording and the mix */
  // Both have their own view, playhead, undo steps and tags. Those of the one that isn't on screen wait in here.
  const aside = { view: { t0: 0, t1: 60 }, playhead: 0, dirty: false, undo: [], redo: [], tags: {} };
  const TAGS = { artist: "tagArtist", album: "tagAlbum", year: "tagYear" };
  const readTags = () => Object.fromEntries(Object.entries(TAGS).map(([k, id]) => [k, $(id).value]));
  const setTags = (t) => { for (const [k, id] of Object.entries(TAGS)) $(id).value = (t && t[k]) || ""; };
  const recTags = () => (mixing() ? aside.tags : readTags()), mixTags = () => (mixing() ? readTags() : aside.tags);
  function switchSides() {
    stopPlay();
    markNoise(false);
    const now = { view: S.view, playhead: S.playhead, dirty: S.dirty, undo: hist.undo, redo: hist.redo, tags: readTags() };
    S.view = aside.view; S.playhead = aside.playhead; S.dirty = aside.dirty; hist.undo = aside.undo; hist.redo = aside.redo;
    setTags(aside.tags);
    Object.assign(aside, now);
    S.hoverT = null;
    updUndo();
    staticDirty = ovDirty = true;
  }

  /* ===================================================== status and busy */
  function status(msg, kind) {
    const el = $("statusMsg");
    el.textContent = el.title = msg;
    el.className = "msg" + (kind ? " " + kind : "");
  }
  function sprog(p) {
    const el = $("statusProg");
    if (p == null) { el.hidden = true; return; }
    el.hidden = false;
    el.firstElementChild.style.width = clamp(p * 100, 0, 100) + "%";
  }
  const BUSY = { cancelled: false, onCancel: null };
  function busy(title, detail, opt = {}) {
    BUSY.cancelled = false;
    BUSY.onCancel = opt.onCancel || null;
    $("busy").hidden = false;
    $("busyTitle").textContent = title;
    $("busyDetail").textContent = detail || "";
    $("busyCancel").hidden = !opt.cancel;
    $("busyCancel").disabled = false;
    busyProgress(opt.progress ? 0 : null);
  }
  function busyText(title, detail) {
    if (title != null) $("busyTitle").textContent = title;
    if (detail != null) $("busyDetail").textContent = detail;
  }
  function busyProgress(p) {
    const bar = $("busyBar").parentElement;
    if (p == null || !isFinite(p)) { bar.classList.add("indet"); return; }
    bar.classList.remove("indet");
    $("busyBar").style.width = clamp(p * 100, 0, 100) + "%";
  }
  function unbusy() { $("busy").hidden = true; }
  $("busyCancel").onclick = () => {
    BUSY.cancelled = true;
    $("busyCancel").disabled = true;
    busyText(null, "Cancelling…");
    if (BUSY.onCancel) BUSY.onCancel();
  };

  /* ================================================================= audio */
  let actx = null;
  function audioCtx() {
    // Run at the recording's own rate. The browser then converts the finished sound to the device's rate in one go,
    // so pieces played back to back (feedLong, runSpec) join without a tick.
    const rate = !mixing() && S.buf ? S.buf.sampleRate : DECODE_RATE;
    if (actx && actx.sampleRate !== rate && !P.plan) { actx.close(); actx = null; }
    if (!actx) { try { actx = new AudioContext({ sampleRate: rate }); } catch (e) { actx = new AudioContext(); } }
    if (actx.state === "suspended") actx.resume();
    return actx;
  }
  // Decode at a fixed 48 kHz. A normal AudioContext decodes at the sound device's
  // rate, which can be as low as 16 kHz (e.g. a Bluetooth headset in call mode).
  const DECODE_RATE = 48000;
  function decode(ab) {
    try {
      const oc = new OfflineAudioContext(2, 1, DECODE_RATE);
      return oc.decodeAudioData(ab);
    } catch (e) {
      return audioCtx().decodeAudioData(ab);
    }
  }

  /* ================================================================ loading */
  function stripExt(n) { return String(n || "").replace(/\.[^./\\]{1,5}$/, ""); }

  // Recordings longer than this, if they're WebM/Opus (YouTube's format), are decoded
  // a piece at a time instead of all at once (2 hours would need ~3 GB of memory).
  const LONG_SECS = 45 * 60;
  async function loadAudio(blob, label, limit = LONG_SECS) {
    const ab = await blob.arrayBuffer();
    const long = window.TBLong ? TBLong.open(ab, decode) : null;
    if (long && long.duration > limit) {
      busyText("Opening a long recording", label || "");
      await long.calibrate();
      return long;
    }
    try {
      return await decode(long ? ab.slice(0) : ab);
    } catch (e) {
      if (long) { await long.calibrate(); return long; }
      const mb = blob.size / 1048576;
      throw new Error(mb > 150
        ? `Couldn't decode it: at ${Math.round(mb)} MB it's probably too long to open in one piece. Very long recordings work when they're WebM/Opus, which is what YouTube links give.`
        : "This browser can't read its audio. Try an MP3, M4A, WAV, FLAC, OGG, WebM or MP4 file.");
    }
  }

  async function openFile(file) {
    if (!file) return;
    stopPlay();
    busy("Opening " + file.name, "Reading the file…");
    try {
      busyText("Decoding audio", file.name);
      let buf;
      try { buf = await loadAudio(file, file.name); }
      catch (e) { throw new Error(`"${file.name}": ${e.message}`); }
      await adopt(buf, { kind: "file", name: file.name, title: stripExt(file.name), fileSize: file.size }, { blob: file });
    } catch (e) {
      unbusy();
      status(e.message, "warn");
    }
  }

  async function loadDemo(opts = {}) {
    stopPlay();
    busy("Building the demo compilation", "Five short instrumentals joined like a typical upload…");
    await sleep(30);
    try {
      const d = TD.generate();
      const buf = audioCtx().createBuffer(2, d.length, d.sampleRate);
      buf.copyToChannel(d.channels[0], 0);
      buf.copyToChannel(d.channels[1], 1);
      await adopt(buf, { kind: "demo", name: "demo", title: "Demo compilation", artist: "Trim Bench", album: "Demo compilation", sub: "Generated · 5 songs with gaps, a crossfade and a quiet breakdown" }, { restore: opts.restore });
    } catch (e) {
      unbusy();
      status("Couldn't build the demo: " + e.message, "warn");
    }
  }

  function guessTags(src) {
    let artist = src.artist || "", album = src.album || "", year = String(src.year || "");
    let t = String(src.title || "");
    const ym = t.match(/[([]\s*((?:19|20)\d{2})\s*[)\]]/);
    if (ym) { if (!year) year = ym[1]; t = t.replace(ym[0], " "); }
    t = t.replace(/[([{][^)\]}]*\b(full\s*album|official|audio|lyrics?|hq|hd|4k|remaster(?:ed)?|visuali[sz]er|playlist)\b[^)\]}]*[)\]}]/gi, " ")
      .replace(/\bfull\s*album\b/gi, " ").replace(/\s{2,}/g, " ").trim().replace(/^[-–—|:\s]+|[-–—|:\s]+$/g, "");
    const parts = t.split(/\s+[-–—|]\s+/);
    if (!album) {
      if (parts.length >= 2) { if (!artist) artist = parts[0].trim(); album = parts.slice(1).join(" - ").trim(); }
      else album = t;
    }
    if (!artist && src.uploader) artist = src.uploader.replace(/\s*-\s*Topic$/i, "").replace(/\s*VEVO$/i, "").trim();
    return { artist, album, year };
  }

  async function adopt(buf, src, opts = {}) {
    if (mixing()) setMode(S.tab, true);
    stopPlay();
    setBefore(false);
    if (S.projectId) await saveProject();
    // reopening something from History whose audio had to be found again
    const pend = S.pendingRestore;
    S.pendingRestore = null;
    if (!opts.restore && pend && pend.kind === src.kind && Math.abs((pend.duration || 0) - buf.duration) < 1.5 &&
        (src.kind === "youtube" ? pend.url === src.url : pend.name === src.name)) opts.restore = pend;
    S.projectId = null;
    S.long = buf.long ? buf : null;
    if (S.long) buf = { long: true, duration: S.long.duration, sampleRate: S.long.sampleRate, numberOfChannels: S.long.numberOfChannels, length: S.long.length };
    S.buf = buf; S.src = src; S.prep = null; S.feat = null; S.blob = opts.blob || null;
    S.chans = [];
    if (!S.long) for (let c = 0; c < buf.numberOfChannels; c++) S.chans.push(buf.getChannelData(c));
    S.songs = []; S.active = null; S.playhead = 0; S.dirty = false;
    S.sound = noSound(); S.loud = new Map(); S.noises = new Map();
    hist.undo.length = 0; hist.redo.length = 0; updUndo();
    busyText(S.long ? `Reading all ${fmtShort(buf.duration)} of the recording` : "Reading the waveform", src.title || "");
    busyProgress(0);
    S.prep = await TS.prepare(S.long || buf, busyProgress);
    const L = TS.loudness(S.prep);
    S.view = { t0: 0, t1: buf.duration };
    S.sections = [{ a: L.contentStart, b: L.contentEnd }];
    S.secIdx = 0;
    setTags(guessTags(src));
    $("welcome").hidden = true;
    document.title = (src.title || "Untitled") + " — Trim Bench";
    renderSource();
    $("btnChapters").disabled = !(src.chapters && src.chapters.length >= 2);
    $("btnChapters").title = $("btnChapters").disabled ? "This source has no chapter marks" : `Use the ${src.chapters.length} chapter marks from the video`;
    $("optCount").value = "";
    ovDirty = true; staticDirty = true;

    if (opts.restore) { await restoreProject(opts.restore, opts.blob); return; }

    // Decide what to do with it.
    const marks = sourceMarks(src);
    if (marks) {
      setMode("split", true);
      const songs = TS.fromMarks(S.prep, marks.list, { snap: $("optSnap").checked });
      S.songs = songs.map((s) => newSong(s.start, s.end, TS.cleanTitle(s.title)));
      S.active = S.songs.length ? S.songs[0].id : null;
      $("optCount").value = S.songs.length;
      unbusy();
      changed();
      status(`Split into ${S.songs.length} songs using the ${marks.label}. Check the cuts, then export.`);
    } else if (src.kind === "demo" || buf.duration >= 6 * 60) {
      setMode("split", true);
      unbusy();
      changed();
      await findSongs({ initial: true });
    } else {
      setMode("trim", true);
      unbusy();
      changed();
      status(`Loaded ${fmtShort(buf.duration)}. Drag across the waveform to choose what to keep.`);
    }
    await startProject(opts.blob);
  }

  /* ============================================================== history */
  // Every recording you open is kept in History (on this computer) with its cuts,
  // titles and tags, plus the original audio so it can be reopened later.
  const HISTORY_AUDIO_MAX = 400 * 1048576;
  let saveTimer = 0;
  // Keep notifications separate when an edit or a different project overtakes a pending write.
  const saving = { recording: {}, mix: {} };
  function showSaveState() {
    const id = mixing() ? MX.X.id : S.projectId;
    const state = mixing() ? saving.mix : saving.recording;
    const el = $("saveState");
    el.hidden = !isOpen();
    el.textContent = !id ? "Autosave off" : state.id === id && state.label || "Saving…";
    el.className = "helper " + (el.textContent === "Saved" ? "on" : el.textContent === "Saving…" ? "" : "warn");
    el.title = "Project edits in local History. Large source files may need to be reopened.";
  }
  function savingSoon(kind, id) {
    const state = saving[kind] = { id, label: "Saving…" };
    showSaveState();
    return state;
  }
  async function writeHistory(kind, rec) {
    const state = savingSoon(kind, rec.id);
    try { await TBHistory.put(rec); state.label = "Saved"; }
    catch (e) {
      state.label = "Save failed";
      if (saving[kind] === state) status("Couldn't save to History: " + e.message, "warn");
    }
    showSaveState();
    return state.label === "Saved";
  }
  function projectRecord() {
    const src = S.src || {};
    return {
      id: S.projectId, kind: src.kind, title: src.title || src.name || "Untitled", name: src.name || "",
      url: src.url || "", uploader: src.uploader || "", sub: src.sub || "", fileSize: src.fileSize || 0,
      chapters: src.chapters || [], description: String(src.description || "").slice(0, 20000),
      duration: recDur(), mode: S.tab, state: JSON.parse(recSnapshot()),
      tags: recTags(),
      count: $("optCount").value, songCount: exportSongs().length,
      created: S.projectCreated, updated: Date.now(), exported: S.projectExported, audio: S.projectAudio,
    };
  }
  function scheduleSave() {
    if (!S.projectId || !S.buf) return;
    savingSoon("recording", S.projectId);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveProject, 700);
  }
  async function saveProject() {
    clearTimeout(saveTimer);
    if (!S.projectId || !S.buf) return;
    await writeHistory("recording", projectRecord());
  }
  async function keepAudio(blob) {
    if (!blob || blob.size > HISTORY_AUDIO_MAX) return;
    try {
      await TBHistory.putAudio(S.projectId, blob);
      S.projectAudio = { size: blob.size, type: blob.type || "" };
    } catch (e) { S.projectAudio = null; /* disk full: History keeps the cuts only */ }
  }
  async function startProject(blob) {
    S.projectId = TBHistory.newId();
    S.projectCreated = Date.now();
    S.projectExported = 0;
    S.projectAudio = null;
    await keepAudio(blob);
    await saveProject();
    try { await prune(); } catch (e) { /* ignore */ }
    refreshRecent();
  }
  // only so many entries are kept, but never without what's open now
  const prune = () => TBHistory.prune([S.projectId, MX.X.id], MX.aids());
  async function restoreProject(rec, blob) {
    S.projectId = rec.id;
    S.projectCreated = rec.created || Date.now();
    S.projectExported = rec.exported || 0;
    S.projectAudio = rec.audio || null;
    if (!S.projectAudio && blob) await keepAudio(blob);
    const st = rec.state || {};
    S.songs = st.songs || [];
    // before 2.2 every song started checked; all checked now means the same as none checked
    if (S.songs.length && S.songs.every((s) => s.on)) S.songs.forEach((s) => { s.on = false; });
    S.sections = st.sections || (st.sel ? [st.sel] : S.sections);
    S.secIdx = st.secIdx || 0;
    S.active = st.active != null ? st.active : null;
    S.trimMode = st.trimMode || "keep";
    S.sound = Object.assign(noSound(), st.sound);
    for (const s of S.songs) S.nextId = Math.max(S.nextId, s.id + 1);
    setTags(rec.tags);
    $("optCount").value = rec.count || "";
    setMode(rec.mode === "trim" ? "trim" : "split", true);
    unbusy();
    changed();
    await saveProject();
    refreshRecent();
    status(`Reopened "${rec.title}" as you left it${rec.exported ? " (exported " + when(rec.exported) + ")" : ""}.`);
  }
  function srcFromRecord(rec) {
    return { kind: rec.kind, name: rec.name, title: rec.title, uploader: rec.uploader, url: rec.url, sub: rec.sub,
      fileSize: rec.fileSize, chapters: rec.chapters || [], description: rec.description || "" };
  }
  async function openProject(id, opts = {}) {
    let rec;
    try { rec = await TBHistory.get(id); } catch (e) { status("Couldn't read History: " + e.message, "warn"); return; }
    if (!rec) { status("That recording is no longer in History.", "warn"); return; }
    if (rec.kind === "mix") {
      if (MX.X.id === id) setMode("mix"); else await MX.openSaved(rec);
      if (opts.exportAfter && MX.X.id === id) runExport();
      return;
    }
    if (mixing()) setMode(S.tab);
    if (S.projectId === id && S.buf) { if (opts.exportAfter) runExport(); return; }
    stopPlay();
    if (rec.kind === "demo") {
      await loadDemo({ restore: rec });
    } else {
      let blob = null;
      try { blob = rec.audio ? await TBHistory.getAudio(id) : null; } catch (e) { blob = null; }
      if (!blob) {
        S.pendingRestore = rec;
        if (rec.kind === "youtube" && rec.url && helper.on) {
          status(`Getting "${rec.title}" again from YouTube…`);
          await fetchUrl(rec.url);
        } else if (rec.kind === "youtube" && rec.url) {
          S.pendingRestore = null;
          status(`The audio for "${rec.title}" wasn't kept, and downloading it again needs the helper (YouTube).`, "warn");
          return;
        } else {
          status(`The audio for "${rec.title}" wasn't kept (the file is large). Choose the original file, ${rec.name}, to continue where you left off.`);
          $("fileInput").click();
        }
        return;
      }
      busy("Opening " + rec.title, "Decoding audio…");
      try {
        const buf = await loadAudio(blob, rec.title);
        await adopt(buf, srcFromRecord(rec), { restore: rec, blob });
      } catch (e) {
        unbusy();
        status(`Couldn't open "${rec.title}": ${e.message}`, "warn");
        return;
      }
    }
    if (opts.exportAfter && S.projectId === id) runExport();
  }
  function when(ts) {
    const d = new Date(ts), now = new Date(), mins = Math.round((now - d) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + " min ago";
    if (d.toDateString() === now.toDateString()) return "today " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return "yesterday";
    return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
  }
  const sizeText = (b) => (!b ? "0 MB" : b >= 1073741824 ? (b / 1073741824).toFixed(1) + " GB" : Math.max(1, Math.round(b / 1048576)) + " MB");
  const KIND = { youtube: "YouTube", file: "File", demo: "Demo", mix: "Edit & mix" };
  function historyItem(rec, compact) {
    const li = document.createElement("li"), mix = rec.kind === "mix";
    li.className = "hitem" + (rec.id === (mix ? MX.X.id : S.projectId) ? " current" : "");
    const info = document.createElement("div");
    info.className = "hinfo";
    const t = document.createElement("b");
    t.textContent = rec.snapshot ? rec.snapshot + " · " + rec.title : rec.title;
    const sub = document.createElement("span");
    const parts = [KIND[rec.kind] || "", rec.mode === "trim" ? "trim & combine" : plural(rec.songCount || 0, "song", "songs"), fmtShort(rec.duration || 0), "edited " + when(rec.updated)];
    if (rec.snapshot) parts.unshift("Snapshot");
    else if (rec.fromSnapshot) parts.unshift("Copy of " + rec.fromSnapshot);
    if (rec.exported) parts.push("exported " + when(rec.exported));
    const lost = mix ? rec.recs.filter((r) => !r.aid && r.kind !== "demo").length : 0;
    if (!compact && lost) parts.push(lost === rec.recs.length ? "audio not kept" : `audio of ${plural(lost, "recording", "recordings")} not kept`);
    if (!compact && !mix && !rec.audio && rec.kind !== "demo") parts.push(rec.kind === "youtube" ? "audio not kept, downloads again" : "audio not kept");
    if (!compact && rec.audio) parts.push(sizeText(rec.audio.size));
    sub.textContent = parts.filter(Boolean).join(" · ");
    info.append(t, sub);
    li.appendChild(info);
    const acts = document.createElement("div");
    acts.className = "hacts";
    const btn = (label, cls, title, fn) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = cls; b.title = title; b.innerHTML = label;
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      acts.appendChild(b);
    };
    btn(rec.snapshot ? "Open copy" : "Open", "tbtn sm", "Open it with your cuts and titles", () => { $("dlgHistory").close(); openProject(rec.id); });
    if (!compact) {
      if (rec.snapshot) btn("Rename", "tbtn sm", "Rename this snapshot", () => nameSnapshot(rec));
      else btn('<svg><use href="#i-export"/></svg>Export again', "tbtn sm", "Open it and export with the current settings", () => { $("dlgHistory").close(); openProject(rec.id, { exportAfter: true }); });
      btn('<svg><use href="#i-trash"/></svg>', "ibtn sm", "Remove from History (exported files are kept)", async () => {
        if (rec.snapshot && !confirm("Remove the saved snapshot “" + rec.snapshot + "”?")) return;
        await TBHistory.remove(rec.id);
        if (rec.id === S.projectId) S.projectId = null;
        MX.forget(rec.id);
        showSaveState();
        renderHistory();
        refreshRecent();
      });
    }
    li.appendChild(acts);
    li.onclick = () => { if ($("dlgHistory").open) $("dlgHistory").close(); openProject(rec.id); };
    return li;
  }
  async function renderHistory() {
    const list = $("historyList");
    list.textContent = "";
    let all = [];
    try { all = await TBHistory.list(); } catch (e) { $("historyFoot").textContent = "History isn't available: " + e.message; return; }
    const q = $("historySearch").value.trim().toLowerCase();
    const shown = q ? all.filter((r) => [r.title,r.snapshot,r.tags?.artist,r.tags?.album].join(" ").toLowerCase().includes(q)) : all;
    for (const rec of shown) list.appendChild(historyItem(rec, false));
    $("historyEmpty").hidden = shown.length > 0;
    $("historyEmpty").textContent = all.length ? "Nothing matches that search." : "Recordings you open will show up here, with their cuts and titles.";
    const sizes = new Map(); // audio that several entries use is only there once
    for (const r of all) { if (r.audio) sizes.set(r.id, r.audio.size); for (const q of r.recs || []) if (q.aid) sizes.set(q.aid, q.size || 0); }
    const bytes = [...sizes.values()].reduce((a, v) => a + v, 0);
    $("historyFoot").textContent = `${sizeText(bytes)} of local audio · Keeps ${TBHistory.MAX_PROJECTS} recent projects and all named snapshots`;
    $("historyClear").disabled = !all.length;
  }
  async function refreshRecent() {
    const box = $("recent"), list = $("recentList");
    let all = [];
    try { all = await TBHistory.list(); } catch (e) { all = []; }
    list.textContent = "";
    for (const rec of all.slice(0, 5)) list.appendChild(historyItem(rec, true));
    box.hidden = !all.length;
  }
  function showHistory() {
    $("historySearch").value = "";
    const active = mixing() && MX.isOpen();
    $("projectSave").hidden = $("snapshotNew").hidden = !active;
    $("projectVideo").checked = false;
    $("projectVideoLabel").hidden = !active || !MX.X.mix.video;
    $("projectHint").textContent = active
      ? "Save project downloads an editable .trimbench file with all source audio. Snapshots keep a version on this computer."
      : "Open a .trimbench file or choose a local entry below. Save projects and snapshots from Edit & mix.";
    renderHistory();
    $("dlgHistory").showModal();
  }
  let renaming = null;
  function nameSnapshot(rec) {
    renaming = rec;
    $("snapshotTitle").textContent = rec ? "Rename snapshot" : "Save snapshot";
    $("snapshotError").hidden = true;
    $("snapshotName").value = rec?.snapshot || "";
    $("dlgSnapshot").showModal();
    $("snapshotName").select();
  }
  $("snapshotNew").onclick = () => nameSnapshot(null);
  $("snapshotCancel").onclick = () => $("dlgSnapshot").close();
  $("dlgSnapshot").oncancel = (e) => { if ($("snapshotSave").disabled) e.preventDefault(); };
  $("snapshotForm").onsubmit = async (e) => {
    e.preventDefault();
    const name = $("snapshotName").value.trim();
    if ($("snapshotSave").disabled) return;
    if (!name) {
      $("snapshotError").textContent = "Enter a version name.";
      $("snapshotError").hidden = false;
      $("snapshotName").focus();
      return;
    }
    $("snapshotSave").disabled = $("snapshotCancel").disabled = true;
    try {
      if (renaming) await TBHistory.put({...renaming, snapshot:name});
      else await MX.saveVersion(name);
      $("historySearch").value = "";
      $("dlgSnapshot").close();
      renderHistory(); refreshRecent();
    } catch (err) {
      $("snapshotError").textContent = "Couldn't save this snapshot. " + err.message;
      $("snapshotError").hidden = false;
    } finally {
      $("snapshotSave").disabled = $("snapshotCancel").disabled = false;
    }
  };
  $("projectOpen").onclick = () => $("projectInput").click();
  $("projectInput").onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = "";
    $("dlgHistory").close();
    MX.openPortable(file);
  };
  $("projectSave").onclick = () => {
    $("dlgHistory").close();
    MX.savePortable($("projectVideo").checked);
  };

  function sourceMarks(src) {
    if (src.chapters && src.chapters.length >= 2) {
      return { label: "video's chapters", list: src.chapters.map((c) => ({ start: c.start, end: c.end, title: c.title })) };
    }
    if (src.description) {
      const p = TS.parseTracklist(src.description, dur());
      if (p.items.length >= 3 && p.kind === "starts" && p.items[0].time <= 5 && p.items[p.items.length - 1].time < dur()) {
        return { label: "track list in the video description", list: TS.marksFromItems(p.items, "starts") };
      }
    }
    return null;
  }

  function renderSource() {
    const el = $("srcName");
    el.textContent = "";
    if (!S.buf) { el.innerHTML = "<b>No recording loaded</b>"; return; }
    const b = document.createElement("b");
    b.textContent = S.src.title || S.src.name || "Untitled";
    el.appendChild(b);
    const sub = document.createElement("span");
    sub.className = "sub";
    sub.textContent = S.src.sub || (S.src.kind === "youtube" ? "YouTube" + (S.src.uploader ? " · " + S.src.uploader : "") : S.src.name || "");
    el.appendChild(sub);
    el.title = S.src.url || S.src.name || "";
    $("mDur").textContent = fmt(dur(), 1);
    $("mRate").textContent = (S.buf.sampleRate / 1000).toFixed(1) + " kHz";
    const ch = S.buf.numberOfChannels;
    $("mCh").textContent = ch === 1 ? "mono" : ch === 2 ? "stereo" : ch + " ch";
  }

  /* ====================================================== YouTube fetch */
  // While the Edit & mix tab is open, the audio goes into the mix. lost: the recording in it this is meant to bring back
  async function fetchUrl(raw, lost) {
    const mix = mixing();
    let url = String(raw || "").trim();
    if (!url) { $("urlInput").focus(); return; }
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    if (!helper.on) { showYtDialog("standalone"); return; }
    if (!helper.status) await refreshHelper();
    if (!helper.status || !helper.status.ytdlp || !helper.status.js_runtime) {
      const ok = await setupYtdlp();
      if (!ok) return;
    }
    stopPlay();
    busy("Getting audio", "Looking up the video…", { progress: true, cancel: true });
    try {
      const job = await api("/api/fetch", { json: { url } });
      const fin = await pollJob(job.id, (j) => {
        busyText(j.phase, j.detail || (j.percent != null ? Math.round(j.percent) + "%" : ""));
        busyProgress(j.percent != null ? j.percent / 100 : null);
      }, () => BUSY.cancelled);
      if (fin.state === "cancelled") { unbusy(); status("Download cancelled"); return; }
      if (fin.state !== "done") throw new Error(fin.error || "the download failed");
      const r = fin.result;
      busy("Loading audio", r.title || "");
      const res = await api("/api/media/" + r.media, { raw: true });
      const blob = await res.blob();
      busyText("Decoding audio", r.title || "");
      const buf = await loadAudio(blob, r.title, mix ? MX.PIECEWISE : undefined);
      const src = {
        kind: "youtube", name: r.title, title: r.title, uploader: r.uploader, artist: r.artist, album: r.album,
        year: r.release_year || "", url: r.webpage_url, media: r.media, chapters: r.chapters || [], description: r.description || "",
      };
      if (mix) await MX.addAudio(buf, src, blob, lost); else await adopt(buf, src, { blob });
      $("urlInput").value = "";
    } catch (e) {
      unbusy();
      const msg = String(e.message || e);
      status("Couldn't get that link: " + msg.replace(/^\[[^\]]+\]\s*/, ""), "warn");
      if (/update|sign in|confirm|format/i.test(msg)) status("Couldn't get that link: " + msg + " — try More ▸ Update YouTube downloader.", "warn");
    }
  }

  function showYtDialog(kind) {
    const d = $("dlgYtdlp");
    if (kind === "standalone") {
      $("ytTitle").textContent = "YouTube links aren't available here";
      $("ytBody").innerHTML = "Offline mode supports local files and exports. For YouTube links, launch the installed Trim Bench app or run <b>Trim Bench.pyw</b> from the source folder.";
      $("ytInstall").hidden = true;
    } else {
      const need = (helper.status && helper.status.needs) || { ytdlp: true, js: false };
      const parts = [];
      if (need.ytdlp) parts.push("<b>yt-dlp</b>, a free open-source downloader (about 25&nbsp;MB)");
      if (need.js) parts.push("<b>Deno</b>, which yt-dlp needs to read YouTube pages (about 45&nbsp;MB)");
      $("ytTitle").textContent = "Set up YouTube downloads";
      $("ytBody").innerHTML = "To get the audio from YouTube links, Trim Bench needs " + parts.join(" and ") +
        ". It downloads them once from their official releases on GitHub and keeps them in its <code>tools</code> folder.";
      $("ytInstall").textContent = "Download (" + ((need.ytdlp ? 25 : 0) + (need.js ? 45 : 0)) + " MB)";
      $("ytInstall").hidden = false;
    }
    d.returnValue = "";
    d.showModal();
    return new Promise((res) => d.addEventListener("close", () => res(d.returnValue), { once: true }));
  }

  async function setupYtdlp() {
    const ans = await showYtDialog("install");
    if (ans !== "install") return false;
    busy("Setting up YouTube downloads", "Downloading yt-dlp…", { progress: true, cancel: true });
    try {
      const job = await api("/api/setup/ytdlp", { json: {} });
      const fin = await pollJob(job.id, (j) => { busyText(j.phase, j.detail); busyProgress(j.percent != null ? j.percent / 100 : null); }, () => BUSY.cancelled);
      unbusy();
      if (fin.state !== "done") { status(fin.state === "cancelled" ? "Setup cancelled" : "yt-dlp setup failed: " + fin.error, fin.state === "cancelled" ? "" : "warn"); return false; }
      await refreshHelper();
      status("YouTube downloads are ready (yt-dlp " + (fin.result && fin.result.version || "") + (fin.result && fin.result.js_runtime ? ", " + fin.result.js_runtime : "") + ")");
      return true;
    } catch (e) {
      unbusy();
      status("yt-dlp setup failed: " + e.message, "warn");
      return false;
    }
  }

  async function updateYtdlp() {
    if (!helper.on) return;
    if (!helper.status || !helper.status.ytdlp) { await setupYtdlp(); return; }
    status("Updating yt-dlp…"); sprog(null);
    try {
      const job = await api("/api/setup/update", { json: {} });
      const fin = await pollJob(job.id, (j) => status("Updating yt-dlp… " + (j.detail || "")));
      if (fin.state !== "done") throw new Error(fin.error);
      await refreshHelper();
      status("yt-dlp: " + ((fin.result && fin.result.message) || "up to date"));
    } catch (e) { status("Update failed: " + e.message, "warn"); }
  }

  /* ================================================================= modes */
  const TABS = { split: "modeSplit", trim: "modeTrim", mix: "modeMix" }, TIP = $("statusTip").textContent;
  const compact = matchMedia("(max-width: 900px)");
  function choosePanel(panel) {
    panel ||= soundOpen && !mixing() ? "sound" : S.mode === "trim" ? "sections" : "songs";
    $("panels").dataset.current = panel;
    for (const b of document.querySelectorAll("[data-panel]")) b.setAttribute("aria-pressed", b.dataset.panel === panel);
    if (!mixing()) showSound(panel === "sound");
  }
  for (const b of document.querySelectorAll("[data-panel]")) b.onclick = () => choosePanel(b.dataset.panel);
  compact.onchange = () => choosePanel();
  function setMode(m, quiet) {
    const mix = m === "mix";
    if (m !== S.mode) { stopPlay(); setBefore(false); }
    if (mix !== mixing()) { switchSides(); status(""); } // the last message was about the other side
    S.mode = m;
    if (!mix) S.tab = m;
    choosePanel();
    for (const [k, id] of Object.entries(TABS)) {
      $("app").classList.toggle("mode-" + k, k === m);
      $(id).classList.toggle("on", k === m);
      $(id).setAttribute("aria-selected", k === m);
    }
    $("btnSetIn").title = mix ? "Start the piece at the playhead here ( [ )" : m === "split" ? "Move the start of the song under the playhead here ( [ )" : "Start the selected section at the playhead ( [ )";
    $("btnSetOut").title = mix ? "End the piece at the playhead here ( ] )" : m === "split" ? "Move the end of the song under the playhead here ( ] )" : "End the selected section at the playhead ( ] )";
    $("btnSplitHere").title = mix ? "Cut the piece in two at the playhead (S)" : "Cut the song in two at the playhead (S)";
    $("btnZoomSel").title = mix ? "Zoom to what's selected (Z)" : "Zoom to the selected song (Z)";
    $("btnZoomFit").title = mix ? "Show the whole mix (F)" : "Show the whole recording (F)";
    $("btnOpenLbl").textContent = mix ? "Add files" : "Open file";
    $("btnOpen").title = mix ? "Add audio or video files to the mix (Ctrl+O)" : "Open an audio or video file (Ctrl+O)";
    $("dropText").textContent = mix ? "Drop to add to the mix" : "Drop to open";
    $("tagAlbumLbl").textContent = m === "split" ? "Album" : "Title";
    $("statusTip").textContent = mix ? "Drag the waveform to highlight · Drag the title to move · Drag the playhead to seek" : TIP;
    note("");
    if (!quiet) changed();
  }
  function setTrimMode(t) {
    if (t === S.trimMode) return;
    record();
    S.trimMode = t;
    changed();
  }

  /* =========================================================== edits */
  function changed() {
    if (P.loop) stopPlay();
    if (mixing()) { MX.changed(); syncReadouts(); redraw(); measureSoon(); return; }
    tidy();
    renderTable();
    syncReadouts();
    staticDirty = true;
    requestDraw();
    scheduleSave();
    measureSoon();
  }

  function outLength() {
    if (!S.buf) return 0;
    if (S.mode === "split") return exportSongs().reduce((a, s) => a + songLen(s), 0);
    // crossfaded parts overlap, which makes the result shorter
    return D.layout(resultParts().map((p) => Math.round(outLen(p.ranges, p.fx) * 1e6)), S.sound.xf * 1e6).total / 1e6;
  }

  // what works in every tab once there's something on the timeline
  const TRANSPORT = ["btnPlay", "btnStop", "btnHome", "btnTime", "btnLoop", "btnBefore", "btnSetIn", "btnSetOut", "btnSplitHere", "btnZoomIn", "btnZoomOut", "btnZoomFit"];
  function syncReadouts() {
    $("app").classList.toggle("empty", !isOpen());
    if (!S.buf) $("wMix").lastChild.textContent = MX.isOpen() ? "Return to mix" : "Try a demo mix";
    showSaveState();
    updateLcd();
    if (mixing()) {
      const has = MX.has();
      $("lcdTotal").textContent = "/ " + fmtShort(MX.length());
      renderSound();
      for (const id of [...TRANSPORT, "btnSmooth", "mixArrange"]) $(id).disabled = !has;
      $("mixArrange").disabled = !MX.isOpen();
      $("btnZoomSel").disabled = !MX.X.sel.size && !MX.X.mark;
      MX.syncSilence();
      syncExport();
      return;
    }
    const has = !!S.buf;
    $("mOut").textContent = has ? fmtShort(outLength()) : "—";
    $("lcdTotal").textContent = "/ " + fmtShort(dur());
    // trim panel
    renderSections();
    renderSound();
    $("trimKeep").classList.toggle("on", S.trimMode === "keep");
    $("trimDel").classList.toggle("on", S.trimMode === "delete");
    const many = S.sections.length > 1;
    $("trimHint").innerHTML = S.trimMode === "keep"
      ? `${many ? "The sections are joined into one file, in the order of the list" : "Everything outside the section is dropped"}. Result: <b>${fmt(outLength(), 1)}</b>`
      : `${many ? "The sections are" : "The section is"} cut out and the rest is joined. Result: <b>${fmt(outLength(), 1)}</b>`;
    $("btnPlaySel").innerHTML = '<svg><use href="#i-play"/></svg>' + (many ? "Play section " + secNum(S.secIdx) : "Play section");
    $("songPick").hidden = !S.songs.length;
    const k = checkedSongs().length, all = S.songs.length;
    $("btnTrimQuiet").disabled = !has || !all || (!k && !activeSong());
    $("btnTrimQuiet").textContent = k ? "Trim silent edges (" + k + ")" : "Trim silent edges";
    $("songCount").textContent = all ? (k ? `${k} of ${all} checked` : all) : "";
    $("songsEmpty").hidden = all > 0 || !has;
    const chk = $("chkAll");
    chk.checked = all > 0 && k === all;
    chk.indeterminate = k > 0 && k < all;
    chk.disabled = !all;
    chk.title = k ? "Uncheck all songs" : "Check all songs";
    const act = activeSong();
    // Merge / Join work on the checked songs, or on the selected song and the next one
    $("btnMerge").disabled = !comboSongs();
    $("btnJoin").disabled = $("btnMerge").disabled;
    $("btnMergeLbl").textContent = k >= 2 ? `Merge ${k}` : "Merge";
    $("btnJoinLbl").textContent = k >= 2 ? `Join ${k}` : "Join";
    $("btnRemoveLbl").textContent = k ? `Remove ${k}` : "Remove";
    $("btnRemove").disabled = !k && !act;
    for (const id of [...TRANSPORT, "btnFind", "btnTracklist", "btnPlaySel", "btnPlayResult", "btnSelAll", "btnAddSec", "btnSongsToMix", "btnSecsToMix"]) $(id).disabled = !has;
    $("btnSongsToMix").title = `Put ${k ? "the checked songs" : all ? "all the songs" : "the recording"} into Edit & mix, one after the other, to layer and blend them there`;
    $("btnZoomSel").disabled = !has || (S.mode === "split" ? !act : curSec().b - curSec().a < 0.05);
    syncExport();
  }

  function syncExport() {
    if (S.exporting) return;
    const mix = mixing(), has = mix ? MX.has() : !!S.buf;
    $("btnShowExport").disabled = !isOpen();
    $("exportHeading").textContent = mix ? "Export mix" : S.mode === "split" ? "Export songs" : "Export audio";
    const n = S.mode === "split" ? exportSongs().length : 1, k = checkedSongs().length;
    const fmtV = $("optFormat").value, isMp3 = fmtV.startsWith("mp3");
    const combo = S.trimMode === "keep" && S.sections.length > 1;
    $("exportLabel").textContent = mix ? "Export mix" : S.mode === "split"
      ? (k && k < S.songs.length ? `Export ${k} checked` : n === 0 ? "Export songs" : n === 1 ? "Export 1 song" : `Export all ${n}`)
      : combo ? "Export combined" : "Export trim";
    $("btnExport").title = mix ? "Saves the mix as one file, just as it plays" : S.mode === "split"
      ? (k ? "Exports only the checked songs. Uncheck them all to export every song." : "Exports every song in the list, each as its own file. Check songs to export only those.")
      : combo ? `Joins the ${S.sections.length} sections into one file, in the order of the Sections list`
        : S.trimMode === "keep" ? "Exports the marked part as one file" : "Exports the recording with the marked parts cut out";
    const seconds = !has ? 0 : mix ? MX.outputLength() : outLength();
    $("btnExport").disabled = seconds < 0.05 || (S.mode === "split" && n === 0);
    exportSummary(seconds, fmtV);
    $("mixNote").textContent = mix ? [MX.notes(), MX.X.mix.endingFade != null ? "Form tools sets the final fade to " + MX.X.mix.endingFade + " s." : ""].filter(Boolean).join(" ") : "";
    $("formWarning").hidden = !(mix && MX.overTime());
    $("formWarning").classList.toggle("warn", mix && MX.overTime());
    $("formWarning").textContent = mix && MX.overTime() ? "Routine exceeds the target by " + fmt(seconds - MX.X.mix.target, 2) + "." : "";
    const folder = exportFolder();
    const sub = S.mode === "split" && folder ? "\\" + folder : "";
    let full = "";
    if (helper.on && helper.status) {
      full = helper.status.output_dir + sub;
      $("destPath").textContent = shortPath(full);
      $("destChange").textContent = "Change…";
      $("destChange").hidden = false;
      $("btnOpenFolder").hidden = false;
    } else if (localDir.handle) {
      $("btnOpenFolder").hidden = true; // only the helper can open File Explorer
      $("destPath").textContent = "…\\" + localDir.handle.name + sub;
      $("destChange").textContent = "Change…";
      $("destChange").hidden = false;
    } else {
      $("btnOpenFolder").hidden = true;
      $("destPath").textContent = S.mode === "split" && n > 1 ? "Downloads, as one .zip" : "Downloads";
      $("destChange").textContent = "Choose a folder…";
      $("destChange").hidden = !localDir.supported;
    }
    $("destPath").title = full || $("destPath").textContent;
    if (isMp3 && !window.lamejs) note("The MP3 encoder is missing. Choose another format or reinstall Trim Bench.", "warn");
  }

  function exportSummary(seconds, format) {
    const el = $("exportSummary");
    if (!seconds) { el.textContent = "No audio to export"; return; }
    const [ext, kbps] = format.split("-");
    const pcm = mixing() ? TM.SR * 2 * 2 : S.buf.sampleRate * S.buf.numberOfChannels * 2;
    const bytes = seconds * (kbps ? Number(kbps) * 125 : pcm * (ext === "flac" ? 0.65 : 1));
    const size = bytes < 1e6 ? Math.ceil(bytes / 1000) + " KB" : bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + " GB" : (bytes / 1e6).toFixed(1) + " MB";
    el.textContent = [ext.toUpperCase() + (kbps ? " " + kbps + " kbps" : ""), fmt(seconds, 1), "≈ " + size].join(" · ");
    el.title = "Estimated total audio size before tags and packaging." + (ext === "flac" ? " Assumes 65% of WAV size. Compression depends on the audio." : "");
  }

  function presetText(format, fade) {
    const label = (id, v) => [...$(id).options].find((o) => o.value === v)?.textContent;
    const f = label("optFormat", format), e = label("optFade", fade);
    return f && e ? f + " · " + e : "";
  }
  function updateExportPrefs() {
    PREFS.format = $("optFormat").value;
    PREFS.fade = $("optFade").value;
    savePrefs();
    note("");
    syncExport();
  }
  function showPresets() {
    const list = $("presetList");
    list.replaceChildren();
    for (const p of PREFS.presets || []) {
      const description = presetText(p.format, p.fade);
      const row = document.createElement("div"), use = document.createElement("button"), remove = document.createElement("button");
      row.className = "h2row";
      use.type = remove.type = "button";
      use.className = "hitem";
      use.innerHTML = '<span class="hinfo"><b></b><span></span></span>';
      use.querySelector("b").textContent = p.name;
      use.querySelector(".hinfo span").textContent = description || "Format unavailable on this computer";
      use.disabled = !description;
      use.onclick = () => {
        $("optFormat").value = p.format;
        $("optFade").value = p.fade;
        updateExportPrefs();
        $("dlgPresets").close();
        status("Applied “" + p.name + "”.");
      };
      remove.className = "linkbtn";
      remove.textContent = "Remove";
      remove.onclick = () => {
        if (confirm("Remove the preset “" + p.name + "”?")) {
          storePresets(PREFS.presets.filter((x) => x !== p));
          showPresets();
        }
      };
      row.append(use, remove);
      list.append(row);
    }
    $("presetHint").textContent = "Save " + presetText($("optFormat").value, $("optFade").value);
    $("presetName").value = "";
    $("presetName").setCustomValidity("");
    if (!$("dlgPresets").open) $("dlgPresets").showModal();
  }
  function storePresets(presets) {
    const previous = PREFS.presets;
    PREFS.presets = presets;
    if (savePrefs()) return true;
    PREFS.presets = previous;
    status("Unable to save presets. Check local storage permissions.", "warn");
    return false;
  }
  $("presetName").oninput = (e) => e.target.setCustomValidity("");
  $("presetForm").onsubmit = (e) => {
    e.preventDefault();
    const field = $("presetName"), name = field.value.trim(), presets = PREFS.presets || [];
    if (!name || presets.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      field.setCustomValidity(name ? "That name is taken. Choose another name." : "Enter a name.");
      field.reportValidity();
      return;
    }
    if (storePresets([...presets, { name, format: $("optFormat").value, fade: $("optFade").value }])) {
      $("dlgPresets").close();
      status("Saved “" + name + "” on this computer.");
    }
  };
  $("btnPresets").onclick = showPresets;
  $("closePresets").onclick = () => $("dlgPresets").close();
  // C:\Users\name\Music\Trim Bench\X  ->  Music\Trim Bench\X (easier to read in a narrow panel)
  function shortPath(p) { return String(p || "").replace(/^[a-z]:\\users\\[^\\]+\\/i, ""); }
  function exportFolder() {
    return safeName(recTags().album || (S.src && S.src.title) || "", "Trim Bench export");
  }

  // --------------------------------------------------------- song operations
  function selectSong(id, opts = {}) {
    S.active = id;
    const s = activeSong();
    if (s && opts.reveal) reveal(s.start, s.end);
    if (s && opts.seek) seek(s.start);
    renderTableActive();
    syncReadouts();
    staticDirty = true;
    requestDraw();
  }

  // Move a song edge; a boundary shared with the neighbour moves for both.
  function setEdge(song, which, t) {
    const i = songIdx(song.id), prev = S.songs[i - 1], next = S.songs[i + 1], d = dur();
    if (which === "start") {
      const linked = prev && Math.abs(prev.end - song.start) < 1e-6;
      t = clamp(t, 0, song.end - MIN_SONG);
      if (prev && (linked || t < prev.end)) { t = Math.max(t, prev.start + MIN_SONG); prev.end = t; }
      song.start = t;
    } else {
      const linked = next && Math.abs(next.start - song.end) < 1e-6;
      t = clamp(t, song.start + MIN_SONG, d);
      if (next && (linked || t > next.start)) { t = Math.min(t, next.end - MIN_SONG); next.start = t; }
      song.end = t;
    }
    normSkips(song);
    if (prev) normSkips(prev);
    if (next) normSkips(next);
  }

  // ---------------------------------------------- songs made of several parts
  // A song can leave out stretches inside it ("skips"), e.g. after joining two
  // parts of a video. Its audio is start..end minus the skips.
  function normSkips(s) {
    if (!s.skips || !s.skips.length) { delete s.skips; return; }
    let sk = s.skips.map((k) => ({ a: Math.max(k.a, s.start), b: Math.min(k.b, s.end) })).filter((k) => k.b - k.a > 0.01).sort((x, y) => x.a - y.a);
    const merged = [];
    for (const k of sk) { const l = merged[merged.length - 1]; if (l && k.a <= l.b + 0.01) l.b = Math.max(l.b, k.b); else merged.push(k); }
    sk = merged;
    while (sk.length && sk[0].a <= s.start + 0.01) { s.start = sk[0].b; sk.shift(); }
    while (sk.length && sk[sk.length - 1].b >= s.end - 0.01) { s.end = sk[sk.length - 1].a; sk.pop(); }
    if (sk.length) s.skips = sk; else delete s.skips;
  }
  // what's left of a-b without these cuts (in time order)
  function without(a, b, cuts) {
    const out = [];
    for (const k of cuts) { if (k.a > a) out.push({ a, b: k.a }); a = Math.max(a, k.b); }
    if (b > a) out.push({ a, b });
    return out;
  }
  // "Shorten silences": the parts of a-b to leave out, so no silence stays longer than about half of `min` seconds.
  const silLeft = (min) => clamp(min / 2, 0.3, 1);
  let silMemo = { prep: null, map: null, runs: null };
  // Every quiet stretch of the recording. With noise running underneath, that's where nothing but the noise is left.
  function quietRuns(prep) {
    const L = TS.loudness(prep), floor = D.noiseFloor(prep.env, prep.envHop), thr = floor == null ? 0 : floor + 4;
    if (floor == null || thr <= L.silThr) return L.runs;
    const out = [], { sm, hopT } = L;
    for (let i = 0, from = -1; i <= sm.length; i++) {
      const quiet = i < sm.length && sm[i] < thr;
      if (quiet && from < 0) from = i;
      else if (!quiet && from >= 0) { if ((i - from) * hopT >= 0.2) out.push({ start: from * hopT, end: Math.min(prep.duration, i * hopT) }); from = -1; }
    }
    return out;
  }
  function silencesIn(a, b, min) {
    if (!min || !S.prep) return [];
    if (silMemo.prep !== S.prep || silMemo.map.size > 2000) silMemo = { prep: S.prep, map: new Map(), runs: silMemo.prep === S.prep ? silMemo.runs : quietRuns(S.prep) };
    const key = a + "," + b + "," + min, had = silMemo.map.get(key);
    if (had) return had;
    const out = [], left = silLeft(min);
    for (const r of silMemo.runs) {
      if (r.end <= a) continue;
      if (r.start >= b) break;
      const p = Math.max(a, r.start), q = Math.min(b, r.end), first = p <= a, last = q >= b;
      if (q - p <= min || (first && last)) continue;
      const x = first ? a : p + (last ? left : left / 2), y = last ? b : q - (first ? left : left / 2);
      if (y - x > 0.05) out.push({ a: x, b: y });
    }
    silMemo.map.set(key, out);
    return out;
  }
  const silOf = (x) => (x.fx && x.fx.sil) || 0;
  // a song's stretches: songParts leaves out what Join left out, songRanges leaves out shortened silences too
  const songParts = (s) => without(s.start, s.end, s.skips || []);
  // Only move outer edges inward. Leave a little room around quiet attacks and tails.
  function trimSilentEdges() {
    if (S.mode !== "split" || !S.prep) return;
    const { runs } = TS.loudness(S.prep), edits = [];
    for (const song of soundTargets()) {
      const parts = songParts(song), first = parts[0], last = parts.at(-1);
      if (!first) continue;
      let { start, end } = song;
      for (const r of runs) {
        if (r.start <= song.start && r.end > song.start && r.end < first.b) start = Math.max(start, r.end - 0.08);
        if (r.end >= song.end && r.start < song.end && r.start > last.a) end = Math.min(end, r.start + 0.08);
      }
      if (end - start >= MIN_SONG && (start !== song.start || end !== song.end)) edits.push({ song, start, end });
    }
    if (!edits.length) { status("No silent edges found on the selected songs."); return; }
    stopPlay();
    record();
    for (const { song, start, end } of edits) Object.assign(song, { start, end });
    changed();
    status("Trimmed silent edges on " + plural(edits.length, "song", "songs") + ". Ctrl+Z undoes it.");
  }
  const songSilences = (s) => (silOf(s) ? songParts(s).flatMap((r) => silencesIn(r.a, r.b, silOf(s))) : []);
  const songRanges = (s) => (silOf(s) ? songParts(s).flatMap((r) => without(r.a, r.b, silencesIn(r.a, r.b, silOf(s)))) : songParts(s));
  const secRanges = (q) => without(q.a, q.b, silencesIn(q.a, q.b, silOf(q)));
  const rawLen = (rs) => rs.reduce((acc, r) => acc + (r.b - r.a), 0);
  const outLen = (rs, fx) => rawLen(rs) / ((fx && fx.speed) || 1); // as it will play and be saved
  const songLen = (s) => outLen(songRanges(s), s.fx);
  // the first / last `sec` seconds of a list of ranges
  function headOf(ranges, sec) {
    const out = [];
    for (const r of ranges) { if (sec <= 0) break; const b = Math.min(r.b, r.a + sec); out.push({ a: r.a, b }); sec -= b - r.a; }
    return out;
  }
  function tailOf(ranges, sec) {
    const out = [];
    for (let i = ranges.length - 1; i >= 0 && sec > 0; i--) { const r = ranges[i], a = Math.max(r.a, r.b - sec); out.unshift({ a, b: r.b }); sec -= r.b - a; }
    return out;
  }
  function inSkip(s, t) { return !!(s && s.skips && s.skips.some((k) => t >= k.a && t < k.b)); }

  // ------------------------------------------------- single-trim sections
  const curSec = () => S.sections[clamp(S.secIdx, 0, S.sections.length - 1)];
  const secAt = (t) => S.sections.findIndex((x) => t >= x.a && t <= x.b);
  // Play order. With Keep, the kept parts are joined in the order of the Sections list, which can be rearranged.
  // Each section carries n, its place in that order; S.sections itself stays in time order for drawing and editing.
  function fixOrder() { S.sections.forEach((x, i) => { if (typeof x.n !== "number") x.n = i; }); } // older projects: time order
  function byPlay() { fixOrder(); return S.sections.map((q, i) => ({ q, i })).sort((x, y) => (x.q.n - y.q.n) || (x.q.a - y.q.a)); }
  const ordered = () => S.trimMode === "keep" && S.sections.length > 1;
  // the number people see: place in the play order (Keep) or in time (Cut)
  function secNum(i) { return ordered() ? byPlay().findIndex((o) => o.i === i) + 1 : i + 1; }
  function nextN() { fixOrder(); return S.sections.reduce((m, q) => Math.max(m, q.n), -1) + 1; }
  function moveSection(i, to) {
    if (!ordered() || !S.sections[i]) return;
    const order = byPlay().map((o) => o.q), q = S.sections[i], from = order.indexOf(q);
    to = clamp(to, 0, order.length - 1);
    if (from < 0 || to === from) return;
    record();
    order.splice(from, 1);
    order.splice(to, 0, q);
    order.forEach((x, k) => { x.n = k; });
    S.secIdx = i;
    changed();
    status(`Moved to place ${to + 1} of ${order.length}. Preview result to hear the new order.`);
  }
  function normSections(keep) {
    const d = dur();
    fixOrder();
    let xs = S.sections.map((x) => ({ a: clamp(Math.min(x.a, x.b), 0, d), b: clamp(Math.max(x.a, x.b), 0, d), n: x.n, ...(x.fx ? { fx: x.fx } : {}) })).sort((p, q) => p.a - q.a);
    const out = [];
    for (const x of xs) {
      const l = out[out.length - 1];
      // overlapping parts become one, which keeps the earlier place in the play order.
      // Parts that only touch (two songs side by side) stay separate, so each keeps its own place.
      if (l && x.a < l.b - 0.005) { l.b = Math.max(l.b, x.b); l.n = Math.min(l.n, x.n); } else { if (l && x.a < l.b) x.a = l.b; out.push(x); }
    }
    xs = out.filter((x) => x.b - x.a >= 0.01);
    xs.slice().sort((p, q) => (p.n - q.n) || (p.a - q.a)).forEach((x, k) => { x.n = k; });
    S.sections = xs.length ? xs : [{ a: 0, b: Math.min(d, 1), n: 0 }];
    const k = keep != null ? S.sections.findIndex((x) => keep >= x.a && keep <= x.b) : -1;
    S.secIdx = k >= 0 ? k : clamp(S.secIdx, 0, S.sections.length - 1);
  }
  function addSection() {
    if (!S.buf) return;
    const d = dur(), t = S.playhead, inside = secAt(t);
    let a = inside >= 0 ? S.sections[inside].b + 0.5 : t;
    const next = S.sections.find((x) => x.a > a + 0.01);
    const b = Math.min(a + 30, next ? next.a - 0.01 : d);
    if (b - a < 0.5) { status("No room for another section here — move the playhead to a free spot.", "warn"); return; }
    record();
    S.sections.push({ a, b, n: nextN() });
    normSections(a + 0.001);
    changed();
    status(`Added section ${secNum(S.secIdx)} at ${fmt(a)}${ordered() ? ". It plays last" : ""}. Drag its edges to adjust.`);
  }
  function removeSection(i) {
    if (S.sections.length < 2) return;
    record();
    S.sections.splice(i, 1);
    S.secIdx = clamp(S.secIdx, 0, S.sections.length - 1);
    changed();
  }
  function setSecEdge(i, which, t) {
    const x = S.sections[i], prev = S.sections[i - 1], next = S.sections[i + 1];
    // an edge shared with the neighbouring part moves for both
    if (which === "a") {
      if (prev && Math.abs(prev.b - x.a) < 1e-6) { x.a = prev.b = clamp(t, prev.a + 0.01, x.b - 0.01); return; }
      x.a = clamp(t, prev ? prev.b : 0, x.b - 0.01);
    } else {
      if (next && Math.abs(next.a - x.b) < 1e-6) { x.b = next.a = clamp(t, x.a + 0.01, next.b - 0.01); return; }
      x.b = clamp(t, x.a + 0.01, next ? next.a : dur());
    }
  }

  function setStartHere() {
    if (!S.buf) return;
    const t = S.playhead;
    if (S.mode === "trim") {
      record();
      const x = curSec();
      if (t < x.b - 0.01) x.a = t; else { x.a = t; x.b = Math.min(dur(), t + 10); }
      normSections(t);
      changed();
      status(`Section ${secNum(S.secIdx)} starts at ${fmt(t)}`);
      return;
    }
    const s = songAt(t) || S.songs.find((x) => x.start >= t);
    if (!s) { status("No song after the playhead to move."); return; }
    record();
    setEdge(s, "start", t);
    S.active = s.id;
    changed();
    status(`${s.title} now starts at ${fmt(s.start)}`);
  }
  function setEndHere() {
    if (!S.buf) return;
    const t = S.playhead;
    if (S.mode === "trim") {
      record();
      const x = curSec();
      if (t > x.a + 0.01) x.b = t; else { x.b = t; x.a = Math.max(0, t - 10); }
      normSections(t - 0.001);
      changed();
      status(`Section ${secNum(S.secIdx)} ends at ${fmt(t)}`);
      return;
    }
    const s = songAt(t) || [...S.songs].reverse().find((x) => x.end <= t);
    if (!s) { status("No song before the playhead to move."); return; }
    record();
    setEdge(s, "end", t);
    S.active = s.id;
    changed();
    status(`${s.title} now ends at ${fmt(s.end)}`);
  }
  function splitHere() {
    if (!S.buf || S.mode !== "split") return;
    const t = S.playhead, s = songAt(t);
    if (s) {
      if (t - s.start < MIN_SONG || s.end - t < MIN_SONG) { status("Too close to the edge of the song to split there."); return; }
      record();
      const b = newSong(t, s.end);
      if (s.skips) { b.skips = s.skips.map((k) => ({ ...k })); }
      // both halves keep the volume; the fade in stays with the first, the fade out with the second
      if (s.fx) { const { fi, fo, ...rest } = s.fx; setFxOf(s, { ...rest, fi }); setFxOf(b, { ...rest, fo }); }
      s.end = t;
      normSkips(s);
      normSkips(b);
      S.songs.push(b);
      S.active = b.id;
      changed();
      status(`Split at ${fmt(t)}`);
      return;
    }
    const next = S.songs.find((x) => x.start > t);
    const end = next ? next.start : Math.max(t + 1, TS.loudness(S.prep).contentEnd);
    if (end - t < 1) { status("Not enough room for a new song here."); return; }
    record();
    const n = newSong(t, Math.min(end, dur()));
    S.songs.push(n);
    S.active = n.id;
    changed();
    status(`Added a song from ${fmt(t)}`);
  }
  // The songs Merge and Join work on: the checked ones, or else the selected song and the next one.
  function comboSongs() {
    const c = checkedSongs();
    if (c.length) return c.length >= 2 ? c : null;
    const s = activeSong(), nx = s && S.songs[songIdx(s.id) + 1];
    return nx ? [s, nx] : null;
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // Merge: one song from the first to the last, keeping everything that plays between them
  // (songs in between become part of it).
  function mergeNext() {
    const list = comboSongs();
    if (!list) { status("Check two or more songs to merge them, or select a song to merge it with the next one."); return; }
    const i0 = songIdx(list[0].id), i1 = songIdx(list[list.length - 1].id), span = S.songs.slice(i0, i1 + 1), s = span[0];
    record();
    const skips = span.flatMap((x) => x.skips || []);
    s.end = span[span.length - 1].end;
    setFxOf(s, { ...s.fx, fo: (list[list.length - 1].fx || {}).fo }); // sounds like the first one, ends like the last
    if (skips.length) s.skips = skips; else delete s.skips;
    normSkips(s);
    S.songs.splice(i0 + 1, span.length - 1);
    S.songs.forEach((x) => { x.on = false; });
    S.active = s.id;
    changed();
    const extra = span.length - list.length;
    status(`Merged ${span.length} songs into “${s.title}”, keeping everything in between` +
      (extra ? ` (including the ${plural(extra, "song", "songs")} between them)` : "") + ". Ctrl+Z undoes it.");
  }
  // Join: one song made of the chosen songs only, leaving out whatever plays between them
  // (a talking break, or unchecked songs in between).
  function joinNext() {
    const list = comboSongs();
    if (!list) { status("Check two or more songs to join them, or select a song to join it with the next one."); return; }
    const i0 = songIdx(list[0].id), i1 = songIdx(list[list.length - 1].id), span = S.songs.slice(i0, i1 + 1), s = span[0];
    record();
    const skips = list.flatMap((x) => x.skips || []);
    for (let k = 1; k < list.length; k++) if (list[k].start - list[k - 1].end > 0.01) skips.push({ a: list[k - 1].end, b: list[k].start });
    s.end = span[span.length - 1].end;
    setFxOf(s, { ...s.fx, fo: (list[list.length - 1].fx || {}).fo }); // sounds like the first one, ends like the last
    if (skips.length) s.skips = skips; else delete s.skips;
    normSkips(s);
    S.songs.splice(i0 + 1, span.length - 1);
    S.songs.forEach((x) => { x.on = false; });
    S.active = s.id;
    changed();
    const dropped = span.length - list.length;
    status(`Joined ${list.length} songs into “${s.title}”: ${fmtShort(songLen(s))} long` +
      (dropped ? `. The ${plural(dropped, "song", "songs")} between them ${dropped === 1 ? "was" : "were"} left out` : "") + ". Ctrl+Z undoes it.");
  }
  function removeSongs(list) {
    list = (list || []).filter(Boolean);
    if (!list.length) return;
    const i = songIdx(list[0].id);
    record();
    S.songs = S.songs.filter((x) => !list.includes(x));
    if (!S.songs.some((x) => x.id === S.active)) S.active = S.songs.length ? S.songs[clamp(i, 0, S.songs.length - 1)].id : null;
    changed();
    status(`Removed ${list.length === 1 ? "“" + list[0].title + "”" : list.length + " songs"} from the list — ${list.length === 1 ? "its" : "their"} audio won't be exported. Ctrl+Z brings ${list.length === 1 ? "it" : "them"} back.`);
  }
  const removeSong = () => removeSongs([activeSong()]);
  const removeChecked = () => { const c = checkedSongs(); removeSongs(c.length ? c : [activeSong()]); };
  function checkAll() {
    if (!S.songs.length) return;
    const on = !S.songs.some((s) => s.on);
    record();
    S.songs.forEach((s) => { s.on = on; });
    changed();
    status(on ? `All ${S.songs.length} songs checked.` : "All songs unchecked. Export will take every song.");
  }
  // a short explanation whenever the checked set changes
  function checkedHint() {
    const k = checkedSongs().length;
    if (k === 1) status("1 song checked. Check another to merge or join them, or export just the checked ones.");
    else if (k >= 2) status(`${k} songs checked. Merge makes them one song, keeping what plays between them. Join makes them one song and leaves that out.`);
    else status("Nothing checked. Export will take every song.");
  }


  /* ========================================================= sections table */
  function renderSections() {
    const tb = $("secBody");
    const ae = document.activeElement;
    if (tb.contains(ae) && ae.matches("input")) return; // don't fight someone typing a time
    tb.textContent = "";
    const many = S.sections.length > 1, ord = ordered();
    $("secTable").classList.toggle("ordered", ord);
    // Keep: listed in the order they'll play, and that order can be changed. Cut: listed in time order.
    const rows = ord ? byPlay() : S.sections.map((q, i) => ({ q, i }));
    rows.forEach(({ q, i }, k) => {
      const tr = document.createElement("tr");
      tr.dataset.i = i;
      if (many && i === S.secIdx) tr.classList.add("active");
      tr.innerHTML = `<td class="c-grip">${ord ? '<span class="grip" title="Drag up or down to change the order">⠿</span>' : ""}</td>` +
        `<td class="c-n">${k + 1}${S.trimMode === "keep" ? fxMark(q) : ""}</td><td><input class="tm" data-edge="a" spellcheck="false"></td>` +
        `<td><input class="tm" data-edge="b" spellcheck="false"></td><td class="c-len"></td>` +
        `<td class="c-act">` +
        (ord ? `<button class="mini" data-act="up" title="Play earlier (Alt+Up)" ${k ? "" : "disabled"}><svg><use href="#i-up"/></svg></button>` +
          `<button class="mini" data-act="down" title="Play later (Alt+Down)" ${k < rows.length - 1 ? "" : "disabled"}><svg><use href="#i-down"/></svg></button>` : "") +
        `<button class="mini" data-act="play" title="Play this section"><svg><use href="#i-play"/></svg></button>` +
        `<button class="mini" data-act="del" title="Remove this section (Delete)" ${many ? "" : "disabled"}><svg><use href="#i-x"/></svg></button></td>`;
      tr.querySelector('[data-edge="a"]').value = fmt(q.a);
      tr.querySelector('[data-edge="b"]').value = fmt(q.b);
      const len = S.trimMode === "keep" ? outLen(secRanges(q), q.fx) : q.b - q.a;
      tr.querySelector(".c-len").textContent = fmt(len, 1);
      tr.querySelector(".c-len").title = lenNote(q.b - q.a, len);
      tb.appendChild(tr);
    });
  }

  /* =========================================================== songs table */
  const rowById = new Map();
  function renderTable() {
    const tb = $("songBody");
    tb.textContent = "";
    rowById.clear();
    S.songs.forEach((s, i) => {
      const tr = document.createElement("tr");
      tr.dataset.id = s.id;
      if (s.id === S.active) tr.classList.add("active");
      if (s.on) tr.classList.add("checked");
      const color = palette()[i % 8];
      tr.innerHTML =
        `<td class="c-inc"><input type="checkbox" ${s.on ? "checked" : ""} title="Check songs to merge, join, remove or export just those"></td>` +
        `<td class="c-n"><span class="sw" style="background:${color}"></span>${pad2(i + 1)}</td>` +
        `<td class="c-title${hasFx(s) ? " fx" : ""}"><input class="tx" spellcheck="false">${fxMark(s)}</td>` +
        `<td class="c-t"><input class="tm st" spellcheck="false"></td>` +
        `<td class="c-t"><input class="tm en" spellcheck="false"></td>` +
        `<td class="c-len"></td>` +
        `<td class="c-act"><span class="state"></span>` +
        `<button class="mini" data-act="in" title="Hear the first ${HEAR} seconds"><svg><use href="#i-hear-in"/></svg></button>` +
        `<button class="mini" data-act="out" title="Hear the last ${HEAR} seconds"><svg><use href="#i-hear-out"/></svg></button>` +
        `<button class="mini" data-act="play" title="Play this song (Enter)"><svg><use href="#i-play"/></svg></button>` +
        `<button class="mini" data-act="export" title="Export just this song"><svg><use href="#i-export"/></svg></button>` +
        `<button class="mini del" data-act="del" title="Remove this song from the list (Delete)"><svg><use href="#i-trash"/></svg></button></td>`;
      const tx = tr.querySelector(".tx");
      tx.value = s.title;
      tx.placeholder = "Track " + pad2(i + 1);
      tr.querySelector(".st").value = fmt(s.start);
      tr.querySelector(".en").value = fmt(s.end);
      setLenCell(tr, s);
      tb.appendChild(tr);
      rowById.set(s.id, tr);
    });
  }
  // says so when speed or shortened silences changed how long something is
  const lenNote = (before, after, more) => (Math.abs(before - after) > 0.05 ? (more ? ". " : "") + `${fmt(before, 1)} in the recording, ${fmt(after, 1)} with the changes in the Sound tab` : "");
  function setLenCell(tr, s) {
    const c = tr.querySelector(".c-len"), parts = s.skips ? s.skips.length + 1 : 1;
    c.textContent = fmtShort(songLen(s)) + (parts > 1 ? ` · ${parts} parts` : "");
    c.title = (parts > 1 ? `${fmtShort(songLen(s))} long, made of ${parts} parts` : "") + lenNote(s.end - s.start - rawLen(s.skips || []), songLen(s), parts > 1);
  }
  function renderTableActive() {
    for (const [id, tr] of rowById) tr.classList.toggle("active", id === S.active);
    const tr = rowById.get(S.active);
    if (tr) tr.scrollIntoView({ block: "nearest" });
  }
  function updateRowTimes(s) {
    const tr = rowById.get(s.id);
    if (!tr) return;
    tr.querySelector(".st").value = fmt(s.start);
    tr.querySelector(".en").value = fmt(s.end);
    setLenCell(tr, s);
  }
  function rowState(id, html) {
    const tr = rowById.get(id);
    if (tr) tr.querySelector(".state").innerHTML = html;
  }

  const songBody = $("songBody");
  let titleBefore = null;
  songBody.addEventListener("focusin", (e) => { if (e.target.matches("input")) titleBefore = snapshot(); });
  songBody.addEventListener("click", (e) => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    const s = S.songs.find((x) => x.id === +tr.dataset.id);
    if (!s) return;
    const btn = e.target.closest("button");
    if (btn) {
      if (btn.dataset.act === "del") { removeSongs([s]); return; }
      selectSong(s.id);
      if (btn.dataset.act === "play") playSong(s);
      else if (btn.dataset.act === "in") playJob(() => songJob(s), { head: HEAR });
      else if (btn.dataset.act === "out") playJob(() => songJob(s), { tail: HEAR });
      else if (btn.dataset.act === "export") runExport({ only: s.id });
      return;
    }
    if (e.target.matches('input[type="checkbox"]')) return;
    if (s.id !== S.active) selectSong(s.id, { reveal: true, seek: !P.plan });
  });
  songBody.addEventListener("dblclick", (e) => {
    const tr = e.target.closest("tr");
    if (tr && !e.target.matches("input")) { const s = S.songs.find((x) => x.id === +tr.dataset.id); if (s) zoomTo(s.start, s.end); }
  });
  songBody.addEventListener("change", (e) => {
    const tr = e.target.closest("tr");
    const s = tr && S.songs.find((x) => x.id === +tr.dataset.id);
    if (!s) return;
    const t = e.target;
    if (t.type === "checkbox") {
      record();
      s.on = t.checked;
      changed();
      checkedHint();
      return;
    }
    if (t.classList.contains("tx")) {
      record(titleBefore || undefined);
      s.title = t.value.trim();
      s.auto = !s.title;
      changed();
      return;
    }
    const v = parseTime(t.value);
    if (v == null) { t.value = fmt(t.classList.contains("st") ? s.start : s.end); return; }
    record(titleBefore || undefined);
    setEdge(s, t.classList.contains("st") ? "start" : "end", v);
    changed();
  });
  songBody.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches("input.tx, input.tm")) {
      e.preventDefault();
      e.target.blur();
    } else if (e.key === "Escape" && e.target.matches("input")) {
      renderTable();
    }
  });

  /* =============================================================== sound */
  const hasFx = (x) => !!(x && x.fx);
  // keep only the settings that do something, so an untouched song has no fx at all
  function setFxOf(x, fx) {
    const o = {};
    for (const k of ["gain", "bass", "mid", "high", "drums", "bline", "pitch", "nr", "hum", "sil"]) if (fx[k]) o[k] = fx[k];
    if (fx.speed && fx.speed !== 1) o.speed = fx.speed;
    if (fx.fi != null) o.fi = fx.fi;
    if (fx.fo != null) o.fo = fx.fo;
    if (Object.keys(o).length) x.fx = o; else delete x.fx;
  }

  // Everything that plays with sound settings or gets saved is described as a job:
  //   parts  in play order: { ranges, fx, loud }. loud = the audio to measure for "Match volume" (null: leave it alone)
  //   xf     crossfade between parts, in seconds; edge: fade for the outer ends that have no fade of their own
  //   raw    parts simply follow each other as in the recording (playing from the playhead)
  // A mix is a job too: { mix: true, jb: what mix.js makes of it, parts, long }.
  // src: the audio of a recording, and what's been measured of it. live() turns false once another one takes its place.
  const audioSrc = () => { const { loud } = S; return { chans: S.chans, long: S.long, sr: S.buf.sampleRate, nch: S.buf.numberOfChannels, loud, noises: S.noises, prep: S.prep, live: () => S.loud === loud }; };
  const edgeFade = () => parseFloat($("optFade").value) || 0;
  function makeJob(parts, o = {}) {
    return { src: audioSrc(), match: S.sound.match, mark: S.sound.noise, xf: 0, edge: edgeFade(), ...o,
      parts: parts.map((p) => ({ ranges: p.ranges, fx: { ...p.fx }, loud: p.loud === undefined ? p.ranges : p.loud })) };
  }
  const songJob = (s) => makeJob([{ ranges: songRanges(s), fx: s.fx }]);
  function sectionJob(q) {
    const cut = S.trimMode === "delete"; // a part that's cut out has no sound settings
    return makeJob([{ ranges: cut ? [{ a: q.a, b: q.b }] : secRanges(q), fx: cut ? null : q.fx, loud: cut ? null : undefined }], { edge: 0 });
  }
  // The parts of the result in Trim & combine, in play order. loud: what to measure when that isn't the part itself
  function resultParts() {
    if (S.trimMode === "keep") return byPlay().map(({ q }) => ({ a: q.a, b: q.b, ranges: secRanges(q), fx: q.fx }));
    const cf = S.sound.cut.fx || {}, ps = resultRanges().map((r) => ({ a: r.a, b: r.b, ranges: without(r.a, r.b, silencesIn(r.a, r.b, cf.sil)) }));
    const loud = ps.flatMap((p) => p.ranges);
    // one sound for the whole result: it fades in at its start and out at its end
    return ps.map((p, k) => ({ ...p, loud, fx: { ...cf, fi: k ? null : cf.fi, fo: k < ps.length - 1 ? null : cf.fo } }));
  }
  const resultJob = () => makeJob(resultParts(), { xf: S.sound.xf });
  // the recording as it is, with each song's (or marked part's) sound applied where it plays
  function throughJob() {
    const own = S.mode === "split" ? S.songs.map((s) => ({ a: s.start, b: s.end, fx: s.fx, loud: songRanges(s) }))
      : S.trimMode === "keep" ? S.sections.map((q) => ({ a: q.a, b: q.b, fx: q.fx, loud: secRanges(q) }))
        : resultParts().map((p) => ({ ...p, fx: { ...p.fx, fi: null, fo: null } }));
    const parts = [];
    let t = 0;
    const gap = (b) => { if (b - t > 1e-6) parts.push({ ranges: [{ a: t, b }], fx: null, loud: null }); };
    for (const x of own) { const a = Math.max(t, x.a); if (x.b <= a) continue; gap(a); parts.push({ ranges: [{ a, b: x.b }], fx: x.fx, loud: x.loud }); t = x.b; }
    gap(dur());
    return makeJob(parts, { raw: true, edge: 0 });
  }
  // nothing to change: plays and saves straight from the recording
  const { EFFECTS, effects } = D; // effects(fx): the settings that need the effects in the sound engine, or null
  const plainJob = (j) => !j.mix && !j.xf && j.parts.every((p) => !(j.match && p.loud) && !p.fx.gain && p.fx.fi == null && p.fx.fo == null && !effects(p.fx));
  // What to measure for "Match volume" and what to learn the noise from: the song (or section) and its effects.
  // Speed doesn't change how loud something is.
  function hearing(ranges, fx, mark = S.sound.noise) {
    const { speed, ...o } = effects(fx) || {}, last = ranges[ranges.length - 1];
    const learn = o.nr ? { mark, a: ranges.length ? ranges[0].a : 0, b: last ? last.b : 0 } : null;
    return { ranges, fx: o, learn, key: loudKey(ranges) + EFFECTS.map((k) => "|" + (o[k] || "")).join("") + (learn ? noiseKey(learn) : "") };
  }

  // Work a job out in samples, ready for the sound engine (dsp.js).
  function makeSpec(job) {
    if (job.mix) return { mix: job.jb, rate: job.rate || 1, src: { sr: TM.SR, nch: 2, long: job.long }, parts: job.parts, total: job.jb.total, plain: false };
    const { sr } = job.src, plain = plainJob(job);
    const parts = job.parts.map((p) => {
      const segs = p.ranges.map((r) => ({ a: Math.round(r.a * sr), b: Math.round(r.b * sr) })).filter((r) => r.b > r.a);
      const inN = segs.reduce((a, r) => a + r.b - r.a, 0), chain = effects(p.fx), hear = hearing(p.loud || p.ranges, p.fx, job.mark);
      return { segs, inN, n: D.outSamples(inN, chain), chain, speed: (chain && chain.speed) || 1, fx: p.fx, loud: job.match && p.loud ? hear : null, learn: hear.learn };
    }).filter((p) => p.inN);
    const lay = D.layout(parts.map((p) => p.n), job.xf * sr), last = parts.length - 1, total = lay.total;
    parts.forEach((p, k) => {
      p.at = lay.at[k]; p.xin = lay.x[k]; p.xout = k < last ? lay.x[k + 1] : 0;
      p.fi = Math.min(p.n, Math.round((p.fx.fi || 0) * sr)); p.fo = Math.min(p.n, Math.round((p.fx.fo || 0) * sr));
      if (p.fi + p.fo > p.n) { p.fi = Math.floor(p.fi * p.n / (p.fi + p.fo)); p.fo = p.n - p.fi; }
      // every join gets a short click-free taper
      p.marks = [];
      p.pre = []; // with effects, joins inside a part are tapered before them
      if (job.raw) return;
      if (k && !p.xin) p.marks.push({ at: 0, r: true });
      let o = 0;
      p.segs.forEach((r, i) => { o += r.b - r.a; if (i < p.segs.length - 1) { if (p.chain) p.pre.push(o); else p.marks.push({ at: o, l: true, r: true }); } });
      if (k < last && !p.xout) p.marks.push({ at: p.n, l: true });
    });
    const F = job.edge > 0 && total > 8 ? Math.max(2, Math.min(Math.round(job.edge * sr), Math.floor(total / 3))) : 0;
    return {
      src: job.src, parts, total, plain,
      fi: parts.length && parts[0].fx.fi == null ? F : 0, fo: parts.length && parts[last].fx.fo == null ? F : 0,
      limit: !plain && (job.match || parts.some((p) => p.fx.gain > 0 || p.xin > 0 || p.chain)),
    };
  }

  // the sound engine runs in a background worker, shared by preview, export and measuring
  let dspOpen = null;
  function dsp() {
    if (!dspOpen) dspOpen = D.open();
    return dspOpen;
  }
  const dspFailed = () => { dspOpen = null; }; // start a new one next time

  async function readPart(src, p, o, len) {
    const out = Array.from({ length: src.nch }, () => new Float32Array(len));
    let base = 0;
    for (const r of p.segs) {
      const n = r.b - r.a, s = Math.max(0, o - base), e = Math.min(n, o + len - base);
      if (e > s) {
        // long recordings: decode just this stretch
        const dec = src.long ? (await src.long.read((r.a + s) / src.sr, (r.a + e) / src.sr)).channels : null;
        out.forEach((x, c) => x.set(dec ? dec[Math.min(c, dec.length - 1)].subarray(0, e - s) : src.chans[c].subarray(r.a + s, r.a + e), base + s - o));
      }
      base += n;
    }
    return out;
  }
  // Runs a spec through the engine and yields the finished sound piece by piece.
  async function* renderSpec(spec, host, { from = 0, to = spec.total, chunk, alive = () => true } = {}) {
    if (spec.mix) { yield* TM.render(spec.mix, host, MX.need, { from, to, block: chunk, alive }); return; }
    const { src } = spec, eng = host.engine({ sr: src.sr, nch: src.nch, total: spec.total, from, fi: spec.fi, fo: spec.fo, limit: spec.limit });
    let pos = from;
    const cut = (out) => { const n = Math.min(out[0].length, to - pos); pos += n; return n === out[0].length ? out : out.map((x) => x.subarray(0, n)); };
    try {
      for (const p of spec.parts) {
        if (p.at + p.n <= from) continue;
        if (pos >= to) return;
        const db = (p.loud ? D.matchDb((await loudness(p.loud, src)).lufs) : 0) + (p.fx.gain || 0);
        const chain = p.chain && { ...p.chain, noise: p.learn ? (await learnNoise(p.learn, src)).power : null };
        if (!alive()) return;
        const off = Math.max(0, from - p.at);
        let o = chain ? D.chainFrom(chain, src.sr, off) : off;
        await eng.begin({ n: p.n, off, gain: db ? D.dbToGain(db) : 1, fi: p.fi, fo: p.fo, marks: p.marks, xin: p.xin, xout: p.xout, ...(chain ? { chain, inN: p.inN, inFrom: o, pre: p.pre } : {}) });
        while (o < p.inN && pos < to) {
          const len = Math.min(chunk || p.inN, p.inN - o), ch = await readPart(src, p, o, len);
          if (!alive()) return;
          const out = cut(await eng.push(ch));
          if (!alive()) return;
          if (out[0].length) yield out;
          o += len;
        }
      }
      if (pos < to) { const out = cut(await eng.finish()); if (out[0].length) yield out; }
    } finally { eng.close(); }
  }
  // the whole job as one piece of audio, for saving. host: the sound engine to use, onProgress(0..1)
  async function renderJob(job, alive, host, onProgress) {
    const spec = makeSpec(job), { sr, nch, long } = spec.src;
    const channels = Array.from({ length: nch }, () => new Float32Array(spec.total));
    let o = 0;
    try {
      for await (const out of renderSpec(spec, spec.plain ? D.pageHost() : host || await dsp(), { alive, chunk: (spec.plain && long ? 600 : long ? 30 : 10) * sr })) {
        out.forEach((x, c) => channels[c].set(x, o));
        o += out[0].length;
        if (onProgress) onProgress(o / spec.total);
      }
    } catch (e) { if (!spec.plain && !host) dspFailed(); throw e; }
    if (alive && !alive()) throw new Error("cancelled");
    return { sampleRate: sr, length: spec.total, channels };
  }

  /* ---------------------------------------------------------- the Sound tab */
  let soundOpen = false;
  function showSound(on) {
    soundOpen = on;
    $("app").classList.toggle("tab-sound", on);
    if (on) $("soundPanel").scrollTop = 0;
    renderSound();
  }
  // What the settings change: the checked songs, or else the selected one. In Trim & combine, the selected section,
  // or the whole result when parts are being cut out. In Edit & mix, the selected pieces.
  function soundTargets() {
    if (mixing()) return MX.targets();
    if (!S.buf) return [];
    if (S.mode === "split") { const c = checkedSongs(), a = activeSong(); return c.length ? c : a ? [a] : []; }
    return S.trimMode === "keep" ? [curSec()] : [S.sound.cut];
  }
  const signed = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1).replace(/\.0$/, "");
  const speedText = (v) => +v.toFixed(2) + "×";
  const secText = (v) => (v ? `${+v.toFixed(1)} s` : "none");
  const louderText = (db) => { const n = Math.round(Math.abs(db)); return n ? `${n} dB ${db > 0 ? "louder" : "quieter"}` : "about as loud as before"; };
  function fxText(x) {
    const f = x.fx || {}, out = [];
    if (f.gain) out.push(`volume ${signed(f.gain)} dB`);
    for (const [k, n] of [["bass", "bass"], ["mid", "middle"], ["high", "treble"], ["drums", "drums"], ["bline", "bass line"]]) if (f[k]) out.push(`${n} ${signed(f[k])} dB`);
    if (f.speed) out.push(`speed ${speedText(f.speed)}`);
    if (f.pitch) out.push(`pitch ${signed(f.pitch)}`);
    if (f.nr) out.push(`noise cleanup ${f.nr} %`);
    if (f.hum) out.push(`${f.hum} Hz hum removed`);
    if (f.sil) out.push("silences shortened");
    if (f.fi != null) out.push(f.fi ? "fade in " + secText(f.fi) : "no fade in");
    if (f.fo != null) out.push(f.fo ? "fade out " + secText(f.fo) : "no fade out");
    return out.join(", ");
  }
  const fxMark = (x) => (hasFx(x) ? `<span class="fxm" title="Sound: ${fxText(x)}"><svg><use href="#i-sound"/></svg></span>` : "");
  const FADES = [0, 0.5, 1, 2, 3, 5, 8, 10, 15, 20];
  for (const id of ["sndIn", "sndOut"]) $(id).innerHTML = '<option value="">Default</option>' + FADES.map((v) => `<option value="${v}">${v ? v + " s" : "None"}</option>`).join("") + '<option value="mix" hidden>Mixed</option>';
  $("sndXf").innerHTML = '<option value="0">None</option>' + Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${i + 1} s</option>`).join("");

  // the sliders: setting, value when it's off, and how the value reads
  const dB = (v) => signed(v) + " dB";
  const SLIDERS = {
    sndGain: ["gain", 0, dB], sndBass: ["bass", 0, dB], sndMid: ["mid", 0, dB], sndHigh: ["high", 0, dB], sndDrums: ["drums", 0, dB], sndBline: ["bline", 0, dB],
    sndSpeed: ["speed", 1, speedText], sndPitch: ["pitch", 0, (v) => signed(v)], sndNr: ["nr", 0, (v) => (v ? v + " %" : "Off")],
  };
  const TONES = [["As recorded", 0, 0, 0], ["More bass", 6, 0, 0], ["Brighter", 0, 0, 5], ["Clearer voice", -5, 4, 2], ["Softer highs", 0, 0, -6], ["Fuller", 4, -2, 3]];
  $("sndTone").innerHTML = TONES.map((p, i) => `<option value="${i}">${p[0]}</option>`).join("") + '<option value="own" hidden>Your own</option>';
  // the pages of the Sound tab, and which settings each one holds
  const PAGES = { vol: ["gain", "fi", "fo"], tone: ["bass", "mid", "high", "drums", "bline"], speed: ["speed", "pitch"], clean: ["nr", "hum", "sil"] };
  let sndPage = "vol";
  function showPage(p) {
    sndPage = p;
    document.querySelectorAll("[data-snd]").forEach((b) => { const on = b.dataset.snd === p; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
    document.querySelectorAll("[data-page]").forEach((d) => { d.hidden = d.dataset.page !== p; });
    $("soundPanel").dataset.showing = p;
    if (p !== "clean") markNoise(false);
    renderSound();
    staticDirty = true;
    requestDraw();
  }
  document.querySelectorAll("[data-snd]").forEach((b) => b.addEventListener("click", () => showPage(b.dataset.snd)));

  function renderSound() {
    const mix = mixing(), split = S.mode === "split", keep = S.trimMode === "keep";
    if (!soundOpen && !mix) return;
    const xs = soundTargets(), none = !xs.length, many = !mix && !split && keep && S.sections.length > 1;
    $("ptabMain").textContent = split ? "Find songs" : "Sections";
    $("sndFor").textContent = none ? (mix ? "No piece selected" : "No song selected") : mix ? (xs.length > 1 ? `${xs.length} pieces` : MX.nameOf(xs[0])) : split ? (xs.length > 1 ? `${xs.length} checked songs` : xs[0].title)
      : !keep ? "The whole result" : many ? `Section ${secNum(S.secIdx)} of ${S.sections.length}` : "The section";
    $("sndFor").title = none ? (mix ? "Click a piece on the timeline to change how it sounds" : "") : "These settings change " + (mix ? (xs.length > 1 ? "the selected pieces" : "this piece") : split ? (xs.length > 1 ? "the checked songs" : "this song") : keep ? "this section" : "the whole result");
    $("sndNav").hidden = !many;
    // several songs with different settings show as Mixed
    const val = (k, d) => { const v = xs.map((x) => (x.fx && x.fx[k] != null ? x.fx[k] : d)); return v.every((q) => q === v[0]) ? v[0] : "mix"; };
    for (const [id, [k, off, text]] of Object.entries(SLIDERS)) {
      const v = none ? off : val(k, off), el = $(id);
      if (v !== "mix") el.value = v;
      el.disabled = none;
      el.nextElementSibling.textContent = v === "mix" ? "Mixed" : text(v);
    }
    for (const [id, k] of [["sndHum", "hum"], ["sndSil", "sil"]]) { $(id).value = String(none ? 0 : val(k, 0)); $(id).disabled = none; }
    const tone = ["bass", "mid", "high"].map((k) => (none ? 0 : val(k, 0))), ti = TONES.findIndex((p) => tone.every((v, i) => v === p[i + 1]));
    $("sndTone").value = ti < 0 ? "own" : String(ti);
    $("sndTone").disabled = none;
    document.querySelectorAll("[data-snd]").forEach((b) => b.classList.toggle("has", xs.some((x) => x.fx && PAGES[b.dataset.snd].some((k) => x.fx[k] != null))));
    if (sndPage === "speed") speedHint(xs, split || keep);
    if (sndPage === "clean") cleanHints(xs, split || keep);
    for (const [id, k] of [["sndIn", "fi"], ["sndOut", "fo"]]) {
      const v = none ? "" : val(k, ""), el = $(id);
      el.options[0].textContent = mix ? "Automatic" : "Default";
      if (v !== "" && v !== "mix" && ![...el.options].some((o) => o.value === String(v))) el.add(new Option(secText(v), v));
      el.value = String(v);
      el.disabled = none;
    }
    const all = mix ? MX.X.mix.clips.length : split ? S.songs.length : keep ? S.sections.length : 1;
    $("sndAll").hidden = all < 2 || xs.length === all || (mix && none);
    $("sndAll").title = `Give every ${mix ? "piece" : split ? "song" : "section"} the same sound settings as this one`;
    $("sndReset").disabled = !xs.some(hasFx);
    // the whole recording, or mix
    const match = mix ? MX.X.mix.match : S.sound.match;
    $("sndMatch").checked = match;
    $("sndMatch").disabled = !isOpen();
    let hint = mix ? "Makes every piece equally loud." : split ? "Makes every song equally loud." : many ? "Makes every section equally loud." : "Sets the usual loudness for music.";
    if (match && !none) {
      const ms = mix ? xs.map((x) => knownLoud(MX.hearing(x), MX.recOf(x))) : (split || keep ? xs.map((x) => hearing(split ? songRanges(x) : secRanges(x), x.fx)) : hearings()).map((h) => knownLoud(h));
      const those = mix ? "The selected pieces" : "The checked songs";
      if (ms.some((m) => !m)) hint = "Measuring…";
      else if (ms.length === 1) { const db = D.matchDb(ms[0].lufs); hint = (mix ? "This piece: " : split ? "This song: " : many ? "This section: " : "") + louderText(db) + "."; }
      else { const d = ms.map((m) => D.matchDb(m.lufs)); const lo = louderText(Math.min(...d)), hi = louderText(Math.max(...d)); hint = lo === hi ? `${those}: ${lo}.` : `${those}: from ${lo} to ${hi}.`; }
      hint = hint[0].toUpperCase() + hint.slice(1);
    }
    $("sndMatchHint").textContent = hint;
    if (mix) { $("sndFadeHint").textContent = xs.length === 1 ? MX.fadeHint(xs[0]) : ""; return; }
    const joins = split ? 0 : resultRanges().length - 1;
    $("sndXf").value = String(S.sound.xf);
    $("sndXf").disabled = joins < 1;
    $("sndXfHint").hidden = split;
    $("sndXfHint").textContent = joins < 1 ? "Add a second section to blend them into each other." : S.sound.xf ? `Neighbouring parts overlap, so the result is ${fmtShort(outLength())} long.` : "";
  }

  const plainRanges = (x) => (S.mode === "split" ? songParts(x) : mixing() || S.trimMode === "keep" ? [{ a: x.a, b: x.b }] : resultRanges());
  const nowRanges = (x) => (S.mode === "split" ? songRanges(x) : mixing() ? plainRanges(x) : S.trimMode === "keep" ? secRanges(x) : resultParts().flatMap((p) => p.ranges));
  function speedHint(xs, one) {
    const on = xs.some((x) => x.fx && (x.fx.speed || x.fx.pitch)), x = xs[0], sp = x && x.fx && x.fx.speed;
    $("sndSpeedHint").textContent = !on ? "Speed keeps the pitch, and pitch keeps the speed."
      : (xs.length === 1 && sp ? `${fmtShort(outLen(nowRanges(x), x.fx))} long instead of ${fmtShort(rawLen(nowRanges(x)))}. ` : "") + "Small changes sound best; big ones sound a little processed.";
  }
  function cleanHints(xs, one) {
    const mix = mixing(), nr = xs.filter((x) => x.fx && x.fx.nr), el = $("sndNrHint"), mark = mix ? null : S.sound.noise;
    const list = nr.map((x) => (mix ? knownNoise(MX.hearing(x).learn, MX.recOf(x)) : knownNoise(hearing(nowRanges(x), x.fx).learn)));
    const what = mix || S.mode === "split" ? "song" : one ? "section" : "result", n0 = list[0], none = list.filter((n) => n && !n.power).length;
    let t = "Turns down steady noise such as hiss or a fan. It can't take out voices or other music.", warn = false;
    if (nr.length && list.some((n) => !n)) t = "Learning what the noise sounds like…";
    else if (nr.length && none) {
      warn = true;
      t = mark ? "The marked stretch is too short to learn from. Mark a longer one." : (none < nr.length ? `${none} of these have no quiet moment to learn the noise from, so they stay as they are.` : `There's no quiet moment to learn the noise from, so nothing changes.`) + (mix ? "" : " Mark a stretch where only the noise plays.");
    } else if (nr.length && mark) t = `Learned from the stretch you marked, ${fmt(mark.a, 1)} to ${fmt(mark.b, 1)}.`;
    else if (nr.length > 1) t = "Learned from the quiet moments of each song.";
    else if (nr.length) t = `Learned from ${n0.secs.toFixed(1)} s of quiet in ${n0.from === "song" ? "this " + what : "the recording"}.`;
    el.textContent = t;
    el.classList.toggle("warn", warn);
    $("sndMark").textContent = marking ? "Cancel" : mark ? "Use the quiet moments instead" : "Mark the noise…";
    $("sndMark").title = mark ? "Forget the marked stretch and learn from the quietest moments again" : "Drag across a stretch of the recording where only the noise plays";
    const cuts = xs.filter(silOf).reduce((a, x) => { const p = plainRanges(x).flatMap((r) => silencesIn(r.a, r.b, silOf(x))); return { n: a.n + p.length, s: a.s + rawLen(p) }; }, { n: 0, s: 0 });
    $("sndSilHint").textContent = !xs.some(silOf) ? "" : cuts.n ? `${plural(cuts.n, "silence", "silences")} shortened, ${fmt(cuts.s, 1)} less. The cuts are hatched on the waveform.` : "No silences that long here.";
  }
  // Marking a stretch of plain noise: the next drag across the waveform sets it.
  let marking = false;
  function markNoise(on) {
    if (marking === on) return;
    marking = on;
    $("wave").style.cursor = on ? "crosshair" : "";
    if (soundOpen) renderSound();
  }
  $("sndMark").onclick = () => {
    if (marking) { markNoise(false); status("Marking cancelled."); return; }
    if (!S.sound.noise) { markNoise(true); status("Drag across the waveform where only the noise plays. Half a second or more is best."); return; }
    record();
    S.sound.noise = null;
    changed();
    playAgain();
    status("Learning the noise from the quietest moments again.");
  };

  // Changes one setting of every target. before: a snapshot from when a slider drag started
  function setSound(fn, before) {
    if (mixing()) { MX.setSound(fn, before); return; }
    const xs = soundTargets();
    if (!xs.length) return;
    if (before === undefined) record();
    for (const x of xs) { const f = { ...x.fx }; fn(f); setFxOf(x, f); }
    changed();
    playAgain();
  }
  document.querySelectorAll("[data-ptab]").forEach((b) => b.addEventListener("click", () => {
    const on = b.dataset.ptab === "sound";
    showSound(on);
    const to = [...document.querySelectorAll(`[data-ptab="${b.dataset.ptab}"]`)].find((x) => x.offsetParent);
    if (to) to.focus({ preventScroll: true });
  }));
  let slideBefore = null; // one undo step per drag
  for (const [id, [k, off]] of Object.entries(SLIDERS)) {
    const el = $(id);
    el.addEventListener("input", () => { if (!slideBefore) slideBefore = snapshot(); setSound((f) => { f[k] = +el.value; }, slideBefore); });
    el.addEventListener("change", () => { if (slideBefore && slideBefore !== snapshot()) record(slideBefore); slideBefore = null; });
    el.addEventListener("dblclick", () => { if (soundTargets().some((x) => x.fx && x.fx[k])) setSound((f) => { delete f[k]; }); });
  }
  for (const [id, k] of [["sndHum", "hum"], ["sndSil", "sil"]]) $(id).addEventListener("change", () => { const v = $(id).value; if (v !== "mix") setSound((f) => { f[k] = +v; }); });
  $("sndTone").onchange = () => { const p = TONES[+$("sndTone").value]; if (p) setSound((f) => { [, f.bass, f.mid, f.high] = p; }); };
  for (const [id, k] of [["sndIn", "fi"], ["sndOut", "fo"]]) $(id).addEventListener("change", () => {
    const v = $(id).value;
    if (v !== "mix") setSound((f) => { if (v === "") delete f[k]; else f[k] = +v; });
  });
  $("sndReset").onclick = () => { setSound((f) => { for (const k of Object.keys(f)) delete f[k]; }); status("Back to the original sound."); };
  $("sndAll").onclick = () => {
    if (mixing()) { MX.applyToAll(); return; }
    const x = soundTargets()[0], split = S.mode === "split", list = split ? S.songs : S.sections;
    if (!x) return;
    record();
    const f = { ...x.fx };
    for (const q of list) setFxOf(q, f);
    changed();
    playAgain();
    status(`All ${list.length} ${split ? "songs" : "sections"} now have the same sound settings. Ctrl+Z undoes it.`);
  };
  $("sndMatch").onchange = () => {
    const on = $("sndMatch").checked;
    if (mixing()) MX.setMatch(on);
    else {
      record();
      S.sound.match = on;
      changed();
      playAgain();
    }
    status(on ? "Volume matching is on. Preview and export both use it." : "Volume matching is off.");
  };
  $("sndXf").onchange = () => {
    record();
    S.sound.xf = +$("sndXf").value;
    changed();
    playAgain();
    if (S.sound.xf) status(`Neighbouring parts blend over ${S.sound.xf} s. Preview result to hear it.`);
  };
  const stepSection = (d) => {
    const list = byPlay(), k = clamp(list.findIndex((o) => o.i === S.secIdx) + d, 0, list.length - 1);
    S.secIdx = list[k].i;
    reveal(list[k].q.a, list[k].q.b);
    syncReadouts(); staticDirty = true; requestDraw();
  };
  $("sndPrev").onclick = () => stepSection(-1);
  $("sndNext").onclick = () => stepSection(1);

  /* --------------------------------------------------- loudness, measured once per song */
  const loudKey = (rs) => rs.map((r) => Math.round(r.a * 100) + "-" + Math.round(r.b * 100)).join();
  // Work something out once and remember it in `memo`; { value } is filled in when it's done.
  function once(memo, key, work) {
    let m = memo.get(key);
    if (!m) {
      if (memo.size > 400) memo.clear();
      m = { value: null };
      m.wait = work().then((v) => (m.value = v));
      m.wait.catch((e) => { memo.delete(key); if (e.message !== "cancelled") dspFailed(); });
      memo.set(key, m);
    }
    return m.wait;
  }
  const inSamples = (rs, sr) => rs.map((r) => ({ a: Math.round(r.a * sr), b: Math.round(r.b * sr) })).filter((r) => r.b > r.a);
  // How loud something is with its effects (see hearing()). Resolves to { lufs }; knownLoud() has it from then on.
  const loudness = (hear, src) => once(src.loud, hear.key, async () => {
    const segs = inSamples(hear.ranges, src.sr), n = segs.reduce((a, r) => a + r.b - r.a, 0), pre = [];
    segs.slice(0, -1).reduce((o, r) => { pre.push(o + r.b - r.a); return o + r.b - r.a; }, 0);
    const chain = { ...hear.fx, noise: hear.learn ? (await learnNoise(hear.learn, src)).power : null };
    const meter = (await dsp()).meter(src.sr, 2, Object.keys(hear.fx).length ? { chain, n, pre } : null);
    try {
      for (let o = 0, C = (src.long ? 30 : 10) * src.sr; o < n; o += C) {
        if (!src.live()) throw new Error("cancelled"); // another recording was opened
        const ch = await readPart(src, { segs }, o, Math.min(C, n - o));
        await meter.push([ch[0], ch[1] || ch[0].slice()]); // mono plays from both speakers
      }
      return await meter.result();
    } finally { meter.close(); }
  });
  const knownLoud = (hear, src = S) => { const m = src.loud.get(hear.key); return m ? m.value : null; };
  // What the noise sounds like: learned from the stretch marked for it, or else from the song's quietest moments,
  // or else from the quietest of the whole recording. Resolves to { power, level, secs, from }; power is null when
  // there's nothing to learn from, and then the noise is left alone.
  const noiseKey = (l) => (l.mark ? `n${l.mark.a}-${l.mark.b}` : `q${l.a.toFixed(1)}-${l.b.toFixed(1)}`);
  const learnNoise = (l, src) => once(src.noises, noiseKey(l), async () => {
    const listen = async (ranges) => {
      const ear = (await dsp()).noise(src.sr);
      try {
        for (const r of inSamples(ranges, src.sr)) {
          if (!src.live()) throw new Error("cancelled");
          await ear.push(await readPart(src, { segs: [r] }, 0, r.b - r.a));
        }
        return await ear.result();
      } finally { ear.close(); }
    };
    if (l.mark) { const n = await listen([l.mark]); return { power: n && n.power, from: "mark", secs: l.mark.b - l.mark.a }; }
    const { env, envHop, duration } = src.prep;
    for (const [from, a, b] of [["song", l.a - 1, l.b + 1], ["recording", 0, duration]]) {
      const q = D.quietSpots(env, envHop, a, b), n = q && await listen(q.ranges);
      if (n && n.flat > 0.5) return { power: n.power, from, secs: rawLen(q.ranges), level: q.level };
    }
    return { power: null };
  });
  const knownNoise = (l, src = S) => { const m = src.noises.get(noiseKey(l)); return m ? m.value : null; };
  // With "Match volume" or noise cleanup on, measure every song in the background so the numbers are ready.
  let measureTimer = 0, measuring = 0;
  const hearings = () => (S.mode === "split" ? S.songs.map((s) => hearing(songRanges(s), s.fx)) : S.trimMode === "keep" ? S.sections.map((q) => hearing(secRanges(q), q.fx))
    : resultParts().slice(0, 1).map((p) => hearing(p.loud, p.fx)));
  function measureSoon() {
    clearTimeout(measureTimer);
    const mix = mixing(), match = mix ? MX.X.mix.match : S.sound.match, nr = (x) => !!(x && x.fx && x.fx.nr);
    if (mix ? !MX.wantsMeasuring() : !S.buf || !(match || (S.mode === "split" ? S.songs.some(nr) : S.trimMode === "keep" ? S.sections.some(nr) : nr(S.sound.cut)))) { measuring++; return; }
    measureTimer = setTimeout(async () => {
      const me = ++measuring, own = mix ? null : audioSrc();
      for (const { hear, src } of mix ? MX.hearings() : hearings().map((h) => ({ hear: h, src: own }))) {
        if (me !== measuring) return;
        const learn = hear.learn && !knownNoise(hear.learn, src), loud = match && !knownLoud(hear, src);
        if (!hear.ranges.length || !(learn || loud)) continue;
        try { await (loud ? loudness(hear, src) : learnNoise(hear.learn, src)); } catch (e) { if (e.message !== "cancelled") status("Couldn't measure the volume: " + e.message, "warn"); return; }
        if (me !== measuring) return;
        renderSound();
        staticDirty = true;
        requestDraw();
      }
    }, 250);
  }

  /* ============================================================ playback */
  // plan: what plays when: { at, len } in seconds from t0, and { a, rate }: from where in the recording, how fast
  // out: volume control of what's playing now, for smooth handovers. lag: how long the effects took to get going
  const P = { nodes: [], plan: null, t0: 0, total: 0, raf: 0, token: 0, make: null, view: null, out: null, lag: 0.4, loop: null, before: false };
  function setBefore(on) {
    P.before = on;
    $("btnBefore").setAttribute("aria-pressed", on);
    $("btnBefore").textContent = on ? "Before ✓" : "Before";
  }
  // Comparison is confined to playback. Keep the cuts and the timing of a mix intact.
  function previewJob(make) {
    if (P.before && mixing()) return MX.job(true);
    const job = make();
    if (!P.before) return job;
    return { ...job, match: false, edge: 0, xf: 0, parts: job.parts.map((p) => ({ ...p, fx: {} })) };
  }
  function toggleBefore() {
    setBefore(!P.before);
    if (P.loop) startLoop(P.loop);
    else playAgain();
    status(P.before ? "Previewing without sound effects. Export still uses your edits." : "Previewing with your sound settings.");
  }
  function toggleLoop() {
    if (P.loop) { stopPlay(); return; }
    if (mixing()) {
      const { mark } = MX.X, clips = MX.targets();
      if (!mark && !clips.length) { status("Select a piece or drag across a waveform to highlight a stretch to loop."); return; }
      const at = mark ? mark.t0 : Math.min(...clips.map((c) => c.at));
      const to = mark ? mark.t1 : Math.max(...clips.map(TM.endOf));
      startLoop({ make: MX.job, at, to });
    } else if (S.mode === "trim") {
      const q = curSec();
      startLoop({ make: () => sectionJob(q) });
    } else {
      const s = activeSong();
      if (!s) { status("Select a song to loop."); return; }
      startLoop({ make: () => songJob(s) });
    }
  }
  function startLoop(loop) {
    const spec = makeSpec(previewJob(loop.make)), sr = spec.src.sr;
    const from = Math.round((loop.at || 0) * sr);
    const to = loop.to == null ? spec.total : Math.min(spec.total, Math.round(loop.to * sr));
    stopPlay();
    if (to - from < 0.01 * sr) { status("Select a longer stretch with audio to loop."); return; }
    runSpec(spec, from, to, null, loop);
  }
  function newOut(ac) { const g = ac.createGain(); g.connect(ac.destination); return g; }
  // Plays a job. make() builds it, and builds it again when a sound setting changes while it plays.
  // view: nothing (all of it), { head: s }, { tail: s }, or { at: t } to start at a time in the recording (or the mix)
  //       { at, len } in the mix: only that stretch, which is then kept as { at, to }
  function playJob(make, view = {}, hand) {
    if (mixing() ? !MX.has() && !$("dlgRoutine").open && !$("dlgForm").open : !S.buf) return;
    const job = previewJob(make);
    if (job.mix) {
      if (view.len) view = { at: view.at, to: view.at + view.len };
      const spec = makeSpec(job), from = outPos(spec, view.at || 0), to = Math.min(spec.total, view.to ? Math.round(view.to * TM.SR) : Infinity);
      if (from == null || to - from < 0.01 * TM.SR) { stopPlay(); return; }
      runSpec(spec, from, to, hand);
    } else if (plainJob(job)) {
      if (hand) view = { at: S.playhead };
      let rs = job.parts.flatMap((p) => p.ranges);
      if (view.head) rs = headOf(rs, view.head);
      if (view.tail) rs = tailOf(rs, view.tail);
      if (view.at != null) { const i = rs.findIndex((r) => view.at >= r.a - 1e-6 && view.at <= r.b); if (i < 0) return; rs = [{ a: Math.max(rs[i].a, view.at), b: rs[i].b }, ...rs.slice(i + 1)]; }
      if (job.raw) rs = rs.length ? [{ a: rs[0].a, b: rs[rs.length - 1].b }] : rs;
      playRanges(rs);
    } else {
      const spec = makeSpec(job), sr = spec.src.sr;
      let from = 0, to = spec.total;
      if (view.head) to = Math.min(to, Math.round(view.head * sr));
      if (view.tail) from = Math.max(0, to - Math.round(view.tail * sr));
      if (view.at != null) { from = outPos(spec, view.at); if (from == null) return; }
      if (to - from < 0.01 * sr) return;
      runSpec(spec, from, to, hand);
    }
    P.make = make; P.view = view;
  }
  // where a time in the recording lands in a spec's output, in samples
  function outPos(spec, t) {
    const s = Math.round(t * spec.src.sr);
    if (spec.mix) return s < spec.total ? Math.max(0, s) : null;
    for (const p of spec.parts) { let o = p.at; for (const r of p.segs) { if (s >= r.a && s < r.b) return Math.min(p.at + p.n - 1, Math.round(o + (s - r.a) / p.speed)); o += (r.b - r.a) / p.speed; } }
    return null;
  }
  // A sound setting changed: if something is playing, carry on from the same spot with the new sound.
  let againTimer = 0, againN = 0;
  function playAgain() {
    clearTimeout(againTimer);
    const me = ++againN;
    if (!P.plan || !P.make) return;
    againTimer = setTimeout(async () => {
      if (!P.plan || !P.make) return;
      const { make, view, token } = P;
      if (view.head || view.tail || !isFinite(P.t0)) { playJob(make, view); return; } // short listens start over
      // measuring can take a moment: get it done while the old sound keeps playing
      syncPlayhead();
      const job = previewJob(make), spec = plainJob(job) ? null : makeSpec(job), pos = spec && outPos(spec, S.playhead);
      if (job.mix && (pos == null || (view.to && S.playhead >= view.to))) { stopPlay(); return; } // what was playing is gone
      const fancy = !!spec && (job.mix ? partsAt(spec, pos) : spec.parts).some((p) => p.chain);
      if (spec) { try { await readyAt(spec, pos); } catch (e) { return; } }
      if (me !== againN || P.token !== token || !P.plan) return;
      syncPlayhead();
      // the new sound takes over a moment from now, while the old one keeps playing
      const lead = Math.max((job.mix ? job.long : S.long) ? 0.6 : 0.2, fancy ? clamp(P.lag * 1.4 + 0.1, 0.35, 2.5) : 0);
      const now = P.plan.find((p) => S.playhead >= p.a && S.playhead < p.a + p.len * p.rate), t = now ? S.playhead + lead * now.rate : 0;
      const ends = now && t < now.a + now.len * now.rate;
      playJob(make, { at: ends ? t : S.playhead, ...(view.to ? { to: view.to } : {}) }, ends ? { when: audioCtx().currentTime + lead } : null);
    }, 90);
  }
  // The part at this place, which may need measuring before it can play. In a mix, all that play there or start soon after.
  const partsAt = (spec, from) => (spec.mix ? spec.parts.filter((p) => p.at + p.n > from && p.at < from + 2 * TM.SR) : [spec.parts.find((p) => p.at + p.n > (from || 0))].filter(Boolean));
  async function readyAt(spec, from) {
    for (const p of partsAt(spec, from)) {
      if (p.learn) await learnNoise(p.learn, p.src || spec.src);
      if (p.loud) await loudness(p.loud, p.src || spec.src);
    }
  }
  const playThrough = (t) => (mixing() ? playJob(MX.job, { at: t }) : playJob(throughJob, { at: Math.min(t, dur() - 0.001) }));

  // Plays samples [from, to) of a spec, worked out just ahead of the playhead.
  async function runSpec(spec, from, to, hand, loop = null) {
    const ac = audioCtx(), { sr, long } = spec.src, plan = [];
    if (spec.mix) plan.push({ at: 0, len: (to - from) / sr, a: from / sr * spec.rate, rate: spec.rate });
    else for (const p of spec.parts) {
      let o = p.at;
      for (const r of p.segs) {
        const n = (r.b - r.a) / p.speed, a = Math.max(o, from), b = Math.min(o + n, to);
        if (b > a) plan.push({ at: (a - from) / sr, len: (b - a) / sr, a: (r.a + (a - o) * p.speed) / sr, rate: p.speed });
        o += n;
      }
    }
    if (!hand || !P.plan) { hand = null; stopPlay(); P.plan = plan; P.t0 = Infinity; P.total = (to - from) / sr; setPlayIcon(true); }
    const token = ++P.token;
    if (loop) {
      P.loop = loop;
      $("btnLoop").setAttribute("aria-pressed", "true");
    }
    if (!hand) tickPlay();
    const needs = partsAt(spec, from), quiet = needs.some((p) => p.loud && !knownLoud(p.loud, p.src)), wait = quiet || needs.some((p) => p.learn && !knownNoise(p.learn, p.src));
    if (wait) status(quiet ? "Measuring how loud it is before playing…" : "Learning what the noise sounds like…");
    let pos = from, first = true, out1 = null;
    try {
      await readyAt(spec, from);
      // Buffer short repeats for sample-accurate looping. Longer material streams as usual.
      if (loop && to - from <= 15 * sr) {
        const buffer = ac.createBuffer(spec.src.nch, to - from, sr);
        for await (const out of renderSpec(spec, await dsp(), { from, to, chunk: sr, alive: () => token === P.token })) {
          if (token !== P.token) return;
          out.forEach((samples, c) => buffer.copyToChannel(samples, c, pos - from));
          pos += out[0].length;
        }
        if (token !== P.token) return;
        const node = ac.createBufferSource();
        node.buffer = buffer;
        node.loop = true;
        P.out = newOut(ac);
        node.connect(P.out);
        P.nodes.push(node);
        P.t0 = ac.currentTime + 0.02;
        node.start(P.t0);
        if (wait) status("Looping selection");
        return;
      }
      const t1 = performance.now();
      for await (const out of renderSpec(spec, await dsp(), { from, to, chunk: (long ? 4 : 1) * sr, alive: () => P.token === token })) {
        if (P.token !== token) return;
        if (first) {
          first = false;
          if (needs.some((p) => p.chain)) P.lag = (performance.now() - t1) / 1000;
          const at = Math.max(hand ? hand.when : 0, ac.currentTime + 0.03), swap = 0.012;
          out1 = newOut(ac);
          if (hand) { // the old sound sinks while the new one rises
            if (P.out) { P.out.gain.setValueAtTime(1, at); P.out.gain.linearRampToValueAtTime(0, at + swap); }
            out1.gain.setValueAtTime(0, at); out1.gain.linearRampToValueAtTime(1, at + swap);
            for (const n of P.nodes) { try { n.stop(at + swap); } catch (e) { /* already stopped */ } }
            P.nodes = [];
          }
          P.out = out1;
          P.plan = plan; P.t0 = at; P.total = (to - from) / sr;
          if (wait) status("Playing");
        }
        let when = P.t0 + (pos - from) / sr;
        if (when < ac.currentTime + 0.003) { const late = ac.currentTime + 0.03 - when; P.t0 += late; when += late; }
        const ab = ac.createBuffer(out.length, out[0].length, sr);
        out.forEach((x, i) => ab.copyToChannel(x, i));
        const node = ac.createBufferSource();
        node.buffer = ab;
        node.connect(out1);
        node.start(when);
        P.nodes.push(node);
        if (P.nodes.length > 16) P.nodes.splice(0, P.nodes.length - 16);
        pos += out[0].length;
        while (P.t0 + (pos - from) / sr - ac.currentTime > (long ? 10 : 3)) { await sleep(100); if (P.token !== token) return; }
      }
    } catch (e) {
      dspFailed();
      if (P.token === token) { status("Playback stopped: " + e.message, "warn"); stopPlay(); }
    }
  }

  function playRanges(ranges) {
    if (!S.buf) return;
    stopPlay();
    const ac = audioCtx(), t0 = ac.currentTime + (S.long ? 0.3 : 0.04);
    P.out = newOut(ac);
    let acc = 0;
    const plan = [];
    for (const r of ranges) {
      const len = r.b - r.a;
      if (len < 0.01) continue;
      if (!S.long) {
        const n = ac.createBufferSource();
        n.buffer = S.buf;
        n.connect(P.out);
        n.start(t0 + acc, r.a, len);
        P.nodes.push(n);
      }
      plan.push({ at: acc, len, a: r.a, rate: 1 });
      acc += len;
    }
    if (!plan.length) return;
    P.plan = plan; P.t0 = t0; P.total = acc;
    P.token++;
    if (S.long) feedLong(plan, P.token);
    setPlayIcon(true);
    tickPlay();
  }
  // Long recordings play from pieces decoded just ahead of the playhead.
  async function feedLong(plan, token) {
    const ac = audioCtx(), CH = 8, SR = S.long.sampleRate;
    for (const p of plan) {
      const a0 = Math.round(p.a * SR), n = Math.round(p.len * SR);
      for (let o = 0; o < n; o += CH * SR) {
        const when = P.t0 + p.at + o / SR;
        while (when - ac.currentTime > 10) { await sleep(200); if (P.token !== token) return; }
        let r;
        try { r = await S.long.read((a0 + o) / SR, (a0 + Math.min(n, o + CH * SR)) / SR); }
        catch (e) { if (P.token === token) { status("Playback stopped: " + e.message, "warn"); stopPlay(); } return; }
        if (P.token !== token) return;
        const len = r.channels[0].length;
        if (!len) continue;
        const ab = ac.createBuffer(r.channels.length, len, r.sampleRate);
        r.channels.forEach((c, i) => ab.copyToChannel(c, i));
        const node = ac.createBufferSource();
        node.buffer = ab;
        node.connect(P.out);
        node.start(Math.max(when, ac.currentTime));
        P.nodes.push(node);
        if (P.nodes.length > 8) P.nodes.splice(0, P.nodes.length - 8);
      }
    }
  }
  // put the playhead where the sound is right now
  function syncPlayhead() {
    const el = Math.max(0, audioCtx().currentTime - P.t0);
    // during a crossfade two parts play at once: follow the one coming in
    for (const p of P.plan) if (el >= p.at && el < p.at + p.len) S.playhead = p.a + (el - p.at) * p.rate;
  }
  function tickPlay() {
    if (!P.plan) return;
    const e = audioCtx().currentTime - P.t0;
    if (e >= P.total) {
      if (P.loop) {
        if (!P.nodes[0]?.loop) { startLoop(P.loop); return; }
        P.t0 += Math.floor(e / P.total) * P.total;
      } else {
        const last = P.plan[P.plan.length - 1];
        S.playhead = last.a + last.len * last.rate;
        stopPlay();
        return;
      }
    }
    syncPlayhead();
    follow();
    updateLcd();
    requestDraw();
    P.raf = requestAnimationFrame(tickPlay);
  }
  function stopPlay() {
    if (P.loop) {
      P.loop = null;
      $("btnLoop").setAttribute("aria-pressed", "false");
    }
    P.token++;
    P.make = null;
    for (const n of P.nodes) { try { n.stop(); } catch (e) { /* already stopped */ } }
    P.nodes = [];
    const was = !!P.plan;
    P.plan = null;
    if (P.raf) cancelAnimationFrame(P.raf);
    P.raf = 0;
    setPlayIcon(false);
    if (was) { updateLcd(); requestDraw(); }
  }
  function togglePlay() {
    if (!isOpen()) return;
    if (P.plan) { stopPlay(); return; }
    let from = S.playhead;
    if (from >= (mixing() ? MX.length() : dur()) - 0.05) from = 0;
    playThrough(from);
  }
  function playSong(s) { selectSong(s.id); playJob(() => songJob(s)); }
  function seek(t) {
    if (P.loop) stopPlay();
    S.playhead = clamp(t, 0, dur());
    if (P.plan) playThrough(S.playhead);
    updateLcd();
    requestDraw();
  }
  function setPlayIcon(on) {
    $("btnPlay").querySelector("use").setAttribute("href", on ? "#i-pause" : "#i-play");
    $("btnPlay").title = on ? "Pause (Space)" : "Play from the playhead (Space)";
  }
  function updateLcd() { $("lcdTime").textContent = fmt(S.playhead); }
  function resultRanges() {
    if (S.trimMode === "keep") return byPlay().map(({ q }) => ({ a: q.a, b: q.b }));
    const xs = S.sections.slice().sort((p, q) => p.a - q.a);
    const out = [];
    let a = 0;
    for (const q of xs) { if (q.a > a) out.push({ a, b: q.a }); a = Math.max(a, q.b); }
    if (recDur() > a) out.push({ a, b: recDur() });
    return out;
  }
  function follow() {
    const { t0, t1 } = S.view, span = t1 - t0;
    if (drag || (mixing() && MX.dragging())) return;
    if (S.playhead > t1 - span * 0.02 || S.playhead < t0) setView(S.playhead - span * 0.08, S.playhead - span * 0.08 + span);
  }

  /* ================================================================ view */
  function setView(t0, t1) {
    const d = dur();
    if (!d) return;
    let span = clamp(t1 - t0, Math.min(MIN_SPAN, d), d);
    t0 = clamp(t0, 0, d - span);
    if (t0 === S.view.t0 && t0 + span === S.view.t1) return;
    S.view = { t0, t1: t0 + span };
    staticDirty = true;
    requestDraw();
  }
  function zoomBy(f, at) {
    const { t0, t1 } = S.view, span = t1 - t0;
    if (at == null) at = S.playhead >= t0 && S.playhead <= t1 ? S.playhead : (t0 + t1) / 2;
    const ns = clamp(span * f, Math.min(MIN_SPAN, dur()), dur());
    const k = (at - t0) / span;
    setView(at - k * ns, at - k * ns + ns);
  }
  function zoomTo(a, b) { const pad = (b - a) * 0.04 + 0.2; setView(a - pad, b + pad); }
  function reveal(a, b) {
    const { t0, t1 } = S.view, span = t1 - t0;
    if (a >= t0 && b <= t1) return;
    if (b - a > span) { zoomTo(a, b); return; }
    setView(a - span * 0.1, a - span * 0.1 + span);
  }
  const tToX = (t) => ((t - S.view.t0) / (S.view.t1 - S.view.t0)) * W;
  const xToT = (x) => clamp(S.view.t0 + (x / W) * (S.view.t1 - S.view.t0), 0, dur());

  /* =============================================================== colours */
  const PAL_D = ["#4cc3a6", "#e3b660", "#8f9cf2", "#e57f9b", "#5fb8e6", "#a3cf5d", "#e8955a", "#c58ee6"];
  const PAL_L = ["#1e7a66", "#a36f0c", "#4d5bc4", "#b8436a", "#2a7fb0", "#5d8a1c", "#b85d1c", "#8a4cb3"];
  let C = {};
  function isDark() {
    const t = document.documentElement.dataset.theme;
    return t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  }
  const palette = () => (isDark() ? PAL_D : PAL_L);
  function readColors() {
    const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
    C = { well: v("--well"), wave: v("--wave"), off: v("--wave-off"), line: v("--line"), lineSoft: v("--line-soft"),
      ink: v("--ink"), muted: v("--muted"), faint: v("--faint"), sel: v("--sel"), selSoft: v("--sel-soft"),
      scrim: v("--scrim"), hatch: v("--hatch"), chrome: v("--chrome"), accent: v("--accent"), panel: v("--panel"), font: v("--font"), mono: v("--mono") };
    C.pal = palette();
    hatchPattern = null;
  }
  function rgba(hex, a) {
    const h = hex.replace("#", "");
    const n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  let hatchPattern = null;
  function hatch(ctx) {
    if (hatchPattern) return hatchPattern;
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const x = c.getContext("2d");
    x.strokeStyle = C.hatch;
    x.lineWidth = 1.2;
    x.beginPath(); x.moveTo(0, 8); x.lineTo(8, 0); x.moveTo(-2, 2); x.lineTo(2, -2); x.moveTo(6, 10); x.lineTo(10, 6); x.stroke();
    hatchPattern = ctx.createPattern(c, "repeat");
    return hatchPattern;
  }

  /* ============================================================== canvases */
  const cv = $("cv"), g = cv.getContext("2d"), ov = $("ov"), og = ov.getContext("2d");
  const stat = document.createElement("canvas"), sg = stat.getContext("2d");
  const ovc = document.createElement("canvas"), oc = ovc.getContext("2d");
  let W = 1, H = 1, OW = 1, OH = 1, DPR = 1, staticDirty = true, ovDirty = true, drawPending = false;

  function resize() {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    const r = $("wave").getBoundingClientRect(), o = ov.getBoundingClientRect();
    W = Math.max(1, Math.floor(r.width)); H = Math.max(1, Math.floor(r.height));
    OW = Math.max(1, Math.floor(o.width)); OH = Math.max(1, Math.floor(o.height));
    for (const c of [cv, stat]) { c.width = W * DPR; c.height = H * DPR; }
    for (const c of [ov, ovc]) { c.width = OW * DPR; c.height = OH * DPR; }
    if (mixing()) MX.resized();
    redraw();
  }
  // everything again, or with `quick` only what changes from moment to moment
  function redraw(quick) { if (!quick) staticDirty = ovDirty = true; requestDraw(); }
  function requestDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(() => {
      drawPending = false;
      if (staticDirty) { renderStatic(); staticDirty = false; }
      compose();
      drawOverview();
    });
  }

  function columns(t0, t1, cols, rec = S) {
    const Pp = rec.prep, sr = Pp.sr, n = Pp.n, chs = rec.chans, nch = chs.length;
    const mn = new Float32Array(cols), mx = new Float32Array(cols), rm = new Float32Array(cols), has = new Uint8Array(cols);
    const spp = ((t1 - t0) * sr) / cols;
    let lv = null;
    for (const L of Pp.levels) if (L.bs <= spp) lv = L;
    if (!lv && rec.long) lv = Pp.levels[0];
    const env = Pp.env, eh = Math.round(Pp.envHop * sr), base = t0 * sr;
    for (let x = 0; x < cols; x++) {
      let s0 = Math.floor(base + x * spp), s1 = Math.floor(base + (x + 1) * spp);
      if (s1 <= s0) s1 = s0 + 1;
      if (s0 >= n || s1 <= 0) continue;
      s0 = Math.max(0, s0); s1 = Math.min(n, s1);
      let lo = Infinity, hi = -Infinity;
      if (lv) {
        const b0 = Math.floor(s0 / lv.bs), b1 = Math.min(lv.min.length, Math.max(b0 + 1, Math.ceil(s1 / lv.bs)));
        for (let b = b0; b < b1; b++) { if (lv.min[b] < lo) lo = lv.min[b]; if (lv.max[b] > hi) hi = lv.max[b]; }
      } else {
        for (let i = s0; i < s1; i++) {
          let v = 0;
          for (let c = 0; c < nch; c++) v += chs[c][i];
          v /= nch;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const e0 = Math.floor(s0 / eh), e1 = Math.min(env.length, Math.max(e0 + 1, Math.ceil(s1 / eh)));
      let acc = 0, k = 0;
      for (let e = e0; e < e1; e++) { acc += env[e]; k++; }
      if (lo > hi) { lo = hi = 0; }
      mn[x] = lo; mx[x] = hi; rm[x] = k ? Math.sqrt(acc / k) : 0; has[x] = 1;
    }
    return { mn, mx, rm, has };
  }

  // colour for each waveform column, by what will be exported
  function columnColors(t0, t1, cols) {
    const out = new Array(cols), step = (t1 - t0) / cols;
    if (S.mode === "trim") {
      const live = resultParts().flatMap((p) => p.ranges).sort((p, q) => p.a - q.a);
      for (let x = 0, k = 0; x < cols; x++) {
        const t = t0 + (x + 0.5) * step;
        while (k < live.length && live[k].b <= t) k++;
        out[x] = k < live.length && t >= live[k].a ? C.wave : C.off;
      }
      return out;
    }
    let k = 0;
    const any = S.songs.some((s) => s.on);
    for (let x = 0; x < cols; x++) {
      const t = t0 + (x + 0.5) * step;
      while (k < S.songs.length && S.songs[k].end <= t) k++;
      const s = S.songs[k];
      out[x] = s && t >= s.start && (s.on || !any) && !inSkip(s, t) && !(silOf(s) && songSilences(s).some((q) => t >= q.a && t < q.b)) ? C.pal[k % 8] : C.off;
    }
    return out;
  }

  // Volume and fades as they'll sound, for drawing: { a, b, g (gain), fi, fo } per song or section
  function soundLooks() {
    const known = (rs, fx) => { const m = S.sound.match && knownLoud(hearing(rs, fx)); return m ? D.matchDb(m.lufs) : 0; };
    const look = (a, b, fx, rs, xi = 0, xo = 0) => {
      const f = fx || {}, len = b - a, sp = f.speed || 1; // a 2 s fade covers 3 s of the recording at 1.5x
      let fi = Math.min(len, (f.fi || xi) * sp), fo = Math.min(len, (f.fo || xo) * sp);
      if (fi + fo > len) { fi *= len / (fi + fo); fo = len - fi; }
      return { a, b, g: D.dbToGain(known(rs, fx) + (f.gain || 0)), fi, fo };
    };
    let xs;
    if (S.mode === "split") xs = S.songs.map((s) => look(s.start, s.end, s.fx, songRanges(s)));
    else {
      const list = resultParts(), last = list.length - 1;
      const x = D.layout(list.map((p) => Math.round(outLen(p.ranges, p.fx) * 1e4)), S.sound.xf * 1e4).x.map((v) => v / 1e4);
      xs = list.map((p, k) => look(p.a, p.b, p.fx, p.loud || p.ranges, k ? x[k] : 0, k < last ? x[k + 1] : 0));
    }
    return xs.filter((l) => l.g !== 1 || l.fi || l.fo);
  }
  const fadeAt = (l, t) => {
    const c = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k, 0, 1));
    return (l.fi ? c((t - l.a) / l.fi) : 1) * (l.fo ? c((l.b - t) / l.fo) : 1);
  };

  function renderStatic() {
    const ctx = sg;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = C.well;
    ctx.fillRect(0, 0, W, H);
    if (mixing()) { if (MX.isOpen()) { MX.draw(ctx); drawRuler(ctx); } return; }
    if (!S.buf || !S.prep) return;
    const { t0, t1 } = S.view, top = LANE, bh = H - LANE - RULER, mid = top + bh / 2;
    const amp = (bh / 2 - 4) * (0.95 / Math.max(0.05, S.prep.peak));

    // lane background
    ctx.fillStyle = rgba(C.ink.startsWith("#") ? C.ink : "#888888", 0.03);
    ctx.fillRect(0, 0, W, LANE);
    ctx.fillStyle = C.lineSoft;
    ctx.fillRect(0, LANE - 1, W, 1);

    // region backgrounds
    if (S.mode === "split") {
      const any = S.songs.some((s) => s.on);
      S.songs.forEach((s, i) => {
        const xa = tToX(s.start), xb = tToX(s.end);
        if (xb < 0 || xa > W) return;
        const col = C.pal[i % 8], act = s.id === S.active;
        ctx.fillStyle = rgba(col, act ? 0.14 : 0.06);
        ctx.fillRect(xa, top, xb - xa, bh);
        if (any && !s.on) { ctx.fillStyle = hatch(ctx); ctx.fillRect(xa, top, xb - xa, bh); }
        for (const k of [...(s.skips || []), ...songSilences(s)]) {
          const ka = tToX(k.a), kb = tToX(k.b);
          ctx.fillStyle = C.well; ctx.fillRect(ka, top, kb - ka, bh);
          ctx.fillStyle = hatch(ctx); ctx.fillRect(ka, top, kb - ka, bh);
        }
      });
    } else {
      S.sections.forEach((q) => {
        const xa = tToX(q.a), xb = tToX(q.b);
        if (S.trimMode === "keep") { ctx.fillStyle = C.selSoft; ctx.fillRect(xa, top, xb - xa, bh); }
        else { ctx.fillStyle = hatch(ctx); ctx.fillRect(xa, top, xb - xa, bh); }
      });
      // shortened silences
      ctx.fillStyle = hatch(ctx);
      for (const p of resultParts()) for (const k of silencesIn(p.a, p.b, silOf(p))) ctx.fillRect(tToX(k.a), top, tToX(k.b) - tToX(k.a), bh);
    }

    // centre line
    ctx.fillStyle = C.lineSoft;
    ctx.fillRect(0, Math.round(mid), W, 1);

    // waveform: peak envelope (soft) + RMS body (solid)
    const d = columns(t0, t1, W), cols = columnColors(t0, t1, W), looks = soundLooks();
    // draw it as loud as it will be
    for (const l of looks) {
      const top1 = (bh / 2 - 1) / amp;
      for (let x = Math.max(0, Math.floor(tToX(l.a))), e = Math.min(W, Math.ceil(tToX(l.b))); x < e; x++) {
        const f = l.g * fadeAt(l, t0 + ((x + 0.5) / W) * (t1 - t0));
        d.mn[x] = Math.max(-top1, d.mn[x] * f); d.mx[x] = Math.min(top1, d.mx[x] * f); d.rm[x] *= f;
      }
    }
    for (const pass of [0, 1]) {
      ctx.globalAlpha = pass ? 1 : 0.5;
      let cur = null;
      for (let x = 0; x < W; x++) {
        if (!d.has[x]) continue;
        if (cols[x] !== cur) { cur = cols[x]; ctx.fillStyle = cur; }
        if (pass === 0) {
          const y1 = mid - d.mx[x] * amp, y2 = mid - d.mn[x] * amp;
          ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
        } else {
          const r = Math.min(d.rm[x], Math.max(-d.mn[x], d.mx[x])) * amp;
          ctx.fillRect(x, mid - r, 1, Math.max(1, r * 2));
        }
      }
    }
    ctx.globalAlpha = 1;

    // fades as slopes
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = C.ink;
    ctx.globalAlpha = 0.75;
    for (const l of looks) for (const [a, b] of [[l.a, l.a + l.fi], [l.b - l.fo, l.b]]) {
      const xa = tToX(a), xb = tToX(b);
      if (b - a < 1e-6 || xb < 0 || xa > W || xb - xa < 2) continue;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        for (let k = 0; k <= 24; k++) { const t = a + ((b - a) * k) / 24; ctx.lineTo(tToX(t), mid + side * fadeAt(l, t) * (bh / 2 - 5)); }
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;

    // the stretch marked as noise
    const nz = S.sound.noise;
    if (nz && soundOpen && sndPage === "clean") {
      const xa = tToX(nz.a), w = Math.max(2, tToX(nz.b) - xa);
      ctx.fillStyle = rgba(C.ink, 0.1); ctx.fillRect(xa, top, w, bh);
      ctx.strokeStyle = C.ink; ctx.setLineDash([4, 3]); ctx.strokeRect(xa + 0.5, top + 0.5, w - 1, bh - 1); ctx.setLineDash([]);
      ctx.font = `600 11px ${C.font}`; ctx.textBaseline = "middle"; ctx.fillStyle = C.ink;
      ctx.fillText("noise", clamp(xa + 5, 4, W - 40), top + bh - 10);
    }

    // song labels, edges
    ctx.font = `600 11px ${C.font}`;
    ctx.textBaseline = "middle";
    if (S.mode === "split") {
      S.songs.forEach((s, i) => {
        const xa = tToX(s.start), xb = tToX(s.end);
        if (xb < 0 || xa > W) return;
        const col = C.pal[i % 8], act = s.id === S.active;
        ctx.fillStyle = rgba(col, act ? 0.55 : 0.26);
        ctx.fillRect(xa + 1, 3, Math.max(1, xb - xa - 2), LANE - 6);
        if (xb - xa > 26) {
          ctx.save();
          ctx.beginPath(); ctx.rect(Math.max(0, xa) + 5, 0, Math.min(xb, W) - Math.max(0, xa) - 9, LANE); ctx.clip();
          ctx.fillStyle = C.ink;
          ctx.fillText(s.auto ? s.title : `${pad2(i + 1)}  ${s.title}`, Math.max(0, xa) + 6, LANE / 2 + 0.5);
          ctx.restore();
        }
        ctx.fillStyle = col;
        for (const x of [xa, xb]) if (x >= -1 && x <= W + 1) ctx.fillRect(Math.round(x) - (x === xb ? 1 : 0), 0, act ? 2 : 1, H - RULER);
        for (const k of s.skips || []) {
          const ka = tToX(k.a), kb = tToX(k.b);
          ctx.fillStyle = C.well;
          ctx.fillRect(ka, 3, kb - ka, LANE - 6);
          ctx.fillStyle = col;
          ctx.fillRect(Math.round(ka), LANE, 1, H - RULER - LANE);
          ctx.fillRect(Math.round(kb), LANE, 1, H - RULER - LANE);
          if (kb - ka > 50) { ctx.fillStyle = C.muted; ctx.fillText("left out", ka + 6, LANE / 2 + 0.5); }
        }
      });
      if (hoverEdge) {
        ctx.fillStyle = C.sel;
        ctx.fillRect(Math.round(tToX(hoverEdge.t)) - 1, 0, 3, H - RULER);
      }
    } else {
      if (S.songs.length) drawSongMarks(ctx);
      const many = S.sections.length > 1;
      const nums = many ? new Map((ordered() ? byPlay() : S.sections.map((q, i) => ({ q, i }))).map((o, k) => [o.i, k + 1])) : null;
      S.sections.forEach((q, i) => {
        const xa = tToX(q.a), xb = tToX(q.b), act = many && i === S.secIdx;
        if (xb < -10 || xa > W + 10) return;
        const tag = S.trimMode === "keep" ? "KEEP " + fmt(outLen(secRanges(q), q.fx), 1) : "CUT " + fmt(q.b - q.a, 1);
        ctx.fillStyle = rgba(C.sel.startsWith("#") ? C.sel : "#e3b660", act ? 0.6 : 0.35);
        ctx.fillRect(xa, 3, Math.max(1, xb - xa), LANE - 6);
        let tx = Math.max(0, xa) + 6;
        if (many) {
          // round badge with the section's number: the order the kept parts play in.
          // Narrow parts get it centred above them, so the order shows even when zoomed out.
          const wide = Math.min(xb, W) - Math.max(0, xa) > 30;
          const cx = wide ? Math.max(0, xa) + 14 : (xa + xb) / 2, cy = LANE / 2;
          ctx.fillStyle = C.sel;
          ctx.beginPath(); ctx.arc(cx, cy, 8, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#15181c"; ctx.textAlign = "center";
          ctx.fillText(String(nums.get(i)), cx, cy + 0.5);
          ctx.textAlign = "left";
          tx = cx + 13;
        }
        if (Math.min(xb, W) - tx > 52) {
          ctx.save();
          ctx.beginPath(); ctx.rect(tx - 2, 0, Math.min(xb, W) - tx - 2, LANE); ctx.clip();
          ctx.fillStyle = C.ink; ctx.fillText(tag, tx, LANE / 2 + 0.5);
          ctx.restore();
        }
        for (const x of [xa, xb]) {
          ctx.fillStyle = C.sel;
          ctx.fillRect(Math.round(x) - 1, 0, hoverEdge && Math.abs(tToX(hoverEdge.t) - x) < 1 ? 3 : 2, H - RULER);
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(x - 5, mid - 14, 10, 28, 3) : ctx.rect(x - 5, mid - 14, 10, 28);
          ctx.fill();
        }
      });
      drawSongChips(ctx);
    }
    drawRuler(ctx);
  }

  function drawRuler(ctx) {
    const { t0, t1 } = S.view, span = t1 - t0;
    ctx.fillStyle = C.chrome;
    ctx.fillRect(0, H - RULER, W, RULER);
    ctx.fillStyle = C.line;
    ctx.fillRect(0, H - RULER, W, 1);
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    let st = steps[steps.length - 1];
    for (const s of steps) if ((s / span) * W >= 72) { st = s; break; }
    const minor = st / (String(st)[0] === "2" ? 4 : 5);
    ctx.fillStyle = C.faint;
    if ((minor / span) * W >= 7) for (let t = Math.ceil(t0 / minor) * minor; t <= t1; t += minor) ctx.fillRect(Math.round(tToX(t)), H - RULER, 1, 3);
    ctx.font = `11px ${C.mono}`;
    ctx.textBaseline = "alphabetic";
    for (let t = Math.ceil(t0 / st) * st; t <= t1 + 1e-9; t += st) {
      const x = Math.round(tToX(t));
      ctx.fillStyle = C.muted;
      ctx.fillRect(x, H - RULER, 1, 7);
      const lab = st < 1 ? fmt(t, 1).replace(/^0:/, "") : fmtShort(t);
      ctx.fillText(lab, Math.min(W - ctx.measureText(lab).width - 3, x + 4), H - 6);
    }
  }

  // Trim & combine: the songs from the Split tab show as dashed lines with clickable names.
  // Clicking a name adds the whole song as a section (or takes it out again).
  let songChips = [], hoverChip = null;
  const CHIP_Y = LANE + 4, CHIP_H = 18;
  // the whole recording marked as one section, as it is when a file opens
  const wholeMarked = () => S.sections.length === 1 && S.sections[0].b - S.sections[0].a >= dur() * 0.9;
  function songCovered(s) {
    if (wholeMarked()) return false;
    return songParts(s).every((r) => S.sections.some((q) => q.a <= r.a + 0.02 && q.b >= r.b - 0.02));
  }
  function drawSongMarks(ctx) {
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1;
    let lastX = null;
    S.songs.forEach((s, i) => {
      for (const t of [s.start, s.end]) {
        const x = Math.round(tToX(t)) + 0.5;
        if (x < -1 || x > W + 1 || x === lastX) continue;
        lastX = x;
        ctx.strokeStyle = rgba(C.pal[i % 8], 0.8);
        ctx.beginPath(); ctx.moveTo(x, LANE); ctx.lineTo(x, H - RULER); ctx.stroke();
      }
    });
    ctx.restore();
  }
  function drawSongChips(ctx) {
    songChips = [];
    if (!S.songs.length) return;
    ctx.save();
    ctx.font = `600 11px ${C.font}`;
    ctx.textBaseline = "middle";
    S.songs.forEach((s, i) => {
      const xa = Math.max(0, tToX(s.start)), xb = Math.min(W, tToX(s.end));
      if (xb - xa < 30) return;
      const col = C.pal[i % 8], on = songCovered(s), hov = hoverChip === s.id;
      const label = (on ? "✓ " : "+ ") + (s.auto ? pad2(i + 1) : `${pad2(i + 1)}  ${s.title}`);
      const x = xa + 4, y = CHIP_Y, w = Math.min(ctx.measureText(label).width + 14, xb - xa - 8);
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x + 0.5, y + 0.5, w, CHIP_H, 4) : ctx.rect(x + 0.5, y + 0.5, w, CHIP_H);
      ctx.fillStyle = on ? rgba(col, hov ? 0.5 : 0.36) : rgba(C.well, 0.9);
      ctx.fill();
      ctx.strokeStyle = rgba(col, on || hov ? 1 : 0.6);
      ctx.lineWidth = on || hov ? 1.5 : 1;
      ctx.stroke();
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, w - 4, CHIP_H); ctx.clip();
      ctx.fillStyle = on || hov ? C.ink : C.muted;
      ctx.fillText(label, x + 7, y + CHIP_H / 2 + 1);
      ctx.restore();
      songChips.push({ x0: x, x1: x + w, s });
    });
    ctx.restore();
  }
  function chipAt(x, y) {
    if (S.mode !== "trim" || y < CHIP_Y - 1 || y > CHIP_Y + CHIP_H + 2) return null;
    const c = songChips.find((c) => x >= c.x0 - 1 && x <= c.x1 + 1);
    return c ? c.s : null;
  }
  function toggleSongSection(s) {
    if (!S.buf || !s) return;
    const name = s.auto ? s.title : `“${s.title}”`, rs = songParts(s);
    const own = rs.map((r) => S.sections.findIndex((q) => Math.abs(q.a - r.a) < 0.02 && Math.abs(q.b - r.b) < 0.02));
    if (own.every((k) => k >= 0)) {
      // already marked as its own section(s): clicking again takes it out
      if (own.length >= S.sections.length) { status(`${name} is the only section. Click another song to add it first.`); return; }
      record();
      S.sections = S.sections.filter((q, k) => !own.includes(k));
      normSections();
      changed();
      status(`Took ${name} out of the sections.`);
      return;
    }
    record();
    // the whole recording marked: start over with just this song
    if (wholeMarked()) S.sections = [];
    let n = nextN();
    rs.forEach((r, k) => {
      const q = { a: r.a, b: r.b, n: n++ }, fx = s.fx || {};
      setFxOf(q, { ...fx, fi: k ? null : fx.fi, fo: k < rs.length - 1 ? null : fx.fo });
      S.sections.push(q);
    });
    normSections(rs[0].a + 0.001);
    changed();
    if (S.trimMode === "delete") status(`${name} will be cut out. Click other song names to cut them too.`);
    else if (S.sections.length > 1) status(`Added ${name} as section ${secNum(S.secIdx)}. Songs play in the order you click them; drag rows in the list to change it.`);
    else status(`Marked ${name}. Click more song names to add them; they play in the order you click.`);
  }

  function compose() {
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.clearRect(0, 0, W, H);
    g.drawImage(stat, 0, 0, W, H);
    if (!isOpen()) return;
    const mix = mixing();
    if (S.hoverT != null && !drag && !(mix && MX.dragging())) {
      const x = Math.round(tToX(S.hoverT)) + 0.5;
      g.strokeStyle = C.faint; g.lineWidth = 1; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(x, mix ? 0 : LANE); g.lineTo(x, H - RULER); g.stroke();
      g.setLineDash([]);
    }
    if (mix) MX.overlay(g);
    const px = tToX(S.playhead);
    if (px >= -2 && px <= W + 2) {
      g.fillStyle = C.ink;
      g.fillRect(Math.round(px), 0, mix ? 2 : 1, H - RULER);
      const grip = mix ? 7 : 5;
      g.beginPath(); g.moveTo(px - grip, 0); g.lineTo(px + grip, 0); g.lineTo(px, grip + 2); g.closePath(); g.fill();
    }
  }

  function drawOverview() {
    og.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (!isOpen() || !(mixing() || S.prep)) { og.fillStyle = C.well; og.fillRect(0, 0, OW, OH); return; }
    const d = dur();
    if (ovDirty) {
      oc.setTransform(DPR, 0, 0, DPR, 0, 0);
      oc.fillStyle = C.well;
      oc.fillRect(0, 0, OW, OH);
    }
    if (ovDirty && mixing()) { MX.drawOverview(oc, OW, OH); ovDirty = false; }
    if (ovDirty) {
      const c = columns(0, d, OW), mid = OH / 2, amp = (OH / 2 - 3) * (0.95 / Math.max(0.05, S.prep.peak));
      oc.fillStyle = C.muted;
      oc.globalAlpha = 0.55;
      for (let x = 0; x < OW; x++) if (c.has[x]) { const y1 = mid - c.mx[x] * amp, y2 = mid - c.mn[x] * amp; oc.fillRect(x, y1, 1, Math.max(1, y2 - y1)); }
      oc.globalAlpha = 1;
      ovDirty = false;
    }
    og.drawImage(ovc, 0, 0, OW, OH);
    const x = (t) => (t / d) * OW;
    if (S.mode === "split") {
      const any = S.songs.some((s) => s.on);
      S.songs.forEach((s, i) => {
        og.fillStyle = rgba(C.pal[i % 8], s.on || !any ? 0.85 : 0.3);
        og.fillRect(x(s.start), OH - 5, Math.max(1, x(s.end) - x(s.start) - 1), 4);
        og.fillStyle = rgba(C.pal[i % 8], s.id === S.active ? 0.2 : 0.07);
        og.fillRect(x(s.start), 0, Math.max(1, x(s.end) - x(s.start) - 1), OH - 5);
      });
    } else if (S.mode === "trim") {
      og.fillStyle = rgba(C.sel.startsWith("#") ? C.sel : "#e3b660", 0.8);
      for (const q of S.sections) og.fillRect(x(q.a), OH - 5, Math.max(1, x(q.b) - x(q.a)), 4);
    }
    const va = x(S.view.t0), vb = x(S.view.t1);
    if (vb - va < OW - 1) {
      og.fillStyle = C.scrim;
      og.fillRect(0, 0, va, OH);
      og.fillRect(vb, 0, OW - vb, OH);
      og.strokeStyle = C.accent; og.lineWidth = 1.5;
      og.strokeRect(va + 0.75, 0.75, Math.max(2, vb - va - 1.5), OH - 1.5);
    }
    og.fillStyle = C.ink;
    og.fillRect(Math.round(x(S.playhead)), 0, 1, OH);
  }

  /* ========================================================= interaction */
  const wave = $("wave");
  let drag = null, hoverEdge = null;

  function edgesList() {
    const out = [];
    if (S.mode === "trim") {
      S.sections.forEach((q, i) => { out.push({ t: q.a, trim: "a", i }, { t: q.b, trim: "b", i }); });
      return out;
    }
    S.songs.forEach((s, i) => {
      const prev = S.songs[i - 1], last = out[out.length - 1];
      if (prev && last && last.left === prev && Math.abs(prev.end - s.start) < 1e-6) last.right = s;
      else out.push({ t: s.start, left: null, right: s });
      (s.skips || []).forEach((k, j) => { out.push({ t: k.a, skip: { s, j, side: "a" } }, { t: k.b, skip: { s, j, side: "b" } }); });
      out.push({ t: s.end, left: s, right: null });
    });
    return out;
  }
  function hitEdge(x) {
    let best = null, bd = 7;
    for (const e of edgesList()) {
      const dx = Math.abs(tToX(e.t) - x);
      if (dx < bd || (dx === bd && best)) { bd = dx; best = e; }
    }
    return best;
  }
  function moveEdgeTo(e, t) {
    const d = dur();
    if (e.trim) {
      setSecEdge(e.i, e.trim, t);
      S.secIdx = e.i;
      e.t = S.sections[e.i][e.trim];
      return;
    }
    if (e.skip) {
      const { s, j, side } = e.skip, sk = s.skips[j], prev = s.skips[j - 1], next = s.skips[j + 1];
      if (side === "a") sk.a = clamp(t, prev ? prev.b + 0.05 : s.start + 0.05, sk.b);
      else sk.b = clamp(t, sk.a, next ? next.a - 0.05 : s.end - 0.05);
      e.t = sk[side];
      return;
    }
    const L = e.left, R = e.right;
    let lo = 0, hi = d;
    if (L) lo = L.start + MIN_SONG; else { const i = songIdx(R.id), p = S.songs[i - 1]; lo = p ? p.end : 0; }
    if (R) hi = R.end - MIN_SONG; else { const i = songIdx(L.id), n = S.songs[i + 1]; hi = n ? n.start : d; }
    t = clamp(t, lo, hi);
    if (L) L.end = t;
    if (R) R.start = t;
    e.t = t;
  }
  function localX(e) { return e.clientX - wave.getBoundingClientRect().left; }
  function localY(e) { return e.clientY - wave.getBoundingClientRect().top; }

  // in the mix, all of it goes to mixview.js
  wave.addEventListener("pointerdown", (e) => {
    if (mixing()) { MX.down(e); return; }
    if (!S.buf || e.button !== 0 || !$("busy").hidden) return;
    const chip = chipAt(localX(e), localY(e));
    if (chip && !marking) { e.preventDefault(); toggleSongSection(chip); return; }
    wave.setPointerCapture(e.pointerId);
    const x = localX(e), t = xToT(x), edge = marking ? null : hitEdge(x);
    if (marking) { drag = { kind: "noise", anchor: t, before: snapshot() }; return; }
    if (edge) { drag = { kind: "edge", edge, before: snapshot(), moved: false }; return; }
    if (S.mode === "trim") {
      drag = { kind: "select", anchor: t, x0: x, before: snapshot(), base: S.sections.map((q) => ({ ...q })), add: e.shiftKey, moved: false };
      return;
    }
    if (e.shiftKey) { drag = { kind: "create", anchor: t, x0: x, before: snapshot(), song: null }; return; }
    drag = { kind: "pan", x0: x, v0: { ...S.view }, moved: false };
    wave.style.cursor = "grabbing";
  });
  wave.addEventListener("pointermove", (e) => {
    if (mixing()) { MX.move(e); return; }
    if (!S.buf) return;
    const x = localX(e), t = xToT(x);
    S.hoverT = t;
    $("hoverTime").textContent = fmt(t);
    if (!drag && marking) { wave.style.cursor = "crosshair"; requestDraw(); return; }
    if (!drag) {
      const chip = chipAt(x, localY(e)), cid = chip ? chip.id : null;
      if (cid !== hoverChip) {
        hoverChip = cid;
        staticDirty = true;
        wave.title = chip ? (songCovered(chip) ? `“${chip.title}” is marked. Click to take it out.` : `Click to add “${chip.title}” as a section`) : "";
      }
      if (chip) { wave.style.cursor = "pointer"; if (hoverEdge) { hoverEdge = null; staticDirty = true; } requestDraw(); return; }
      const he = hitEdge(x);
      if (he !== hoverEdge && !(he && hoverEdge && he.t === hoverEdge.t)) { hoverEdge = he; staticDirty = true; }
      wave.style.cursor = he ? "ew-resize" : S.mode === "trim" ? "text" : e.shiftKey ? "copy" : "grab";
      requestDraw();
      return;
    }
    if (drag.kind === "edge") {
      drag.moved = true;
      moveEdgeTo(drag.edge, t);
      $("hoverTime").textContent = fmt(drag.edge.t);
      if (drag.edge.left) updateRowTimes(drag.edge.left);
      if (drag.edge.right) updateRowTimes(drag.edge.right);
      if (drag.edge.skip) updateRowTimes(drag.edge.skip.s);
      if (drag.edge.trim) syncReadouts();
      hoverEdge = drag.edge;
      staticDirty = true;
    } else if (drag.kind === "select") {
      if (Math.abs(x - drag.x0) > 3) drag.moved = true;
      if (drag.moved) {
        const nw = { a: Math.min(drag.anchor, t), b: Math.max(drag.anchor, t), n: 0 };
        if (drag.add) nw.n = drag.base.reduce((m, q) => Math.max(m, typeof q.n === "number" ? q.n : -1), drag.base.length - 1) + 1;
        S.sections = drag.add ? [...drag.base.map((q, k) => ({ n: k, ...q })), nw] : [nw];
        S.sections.sort((p, q) => p.a - q.a);
        S.secIdx = S.sections.indexOf(nw);
        syncReadouts();
        staticDirty = true;
      }
    } else if (drag.kind === "noise") {
      S.sound.noise = { a: clamp(Math.min(drag.anchor, t), 0, dur()), b: clamp(Math.max(drag.anchor, t), 0, dur()) };
      staticDirty = true;
    } else if (drag.kind === "pan") {
      if (Math.abs(x - drag.x0) > 4) drag.moved = true;
      if (drag.moved) { const span = drag.v0.t1 - drag.v0.t0, dt = ((x - drag.x0) / W) * span; setView(drag.v0.t0 - dt, drag.v0.t1 - dt); }
    } else if (drag.kind === "create") {
      const i = S.songs.findIndex((s) => s.start > drag.anchor);
      const prev = S.songs[(i < 0 ? S.songs.length : i) - 1], next = i < 0 ? null : S.songs[i];
      if (prev && drag.anchor < prev.end) return; // started inside a song
      const lo = prev ? prev.end : 0, hi = next ? next.start : dur();
      const a = clamp(Math.min(drag.anchor, t), lo, hi), b = clamp(Math.max(drag.anchor, t), lo, hi);
      if (b - a >= MIN_SONG) {
        if (!drag.song) { drag.song = newSong(a, b); S.songs.push(drag.song); tidy(); renderTable(); }
        drag.song.start = a; drag.song.end = b;
        S.active = drag.song.id;
        updateRowTimes(drag.song);
        staticDirty = true;
      }
    }
    requestDraw();
  });
  function endDrag(e) {
    if (mixing()) { MX.up(e); return; }
    if (!drag) return;
    const d = drag;
    drag = null;
    const x = localX(e), t = xToT(x);
    if (d.kind === "edge") {
      if (d.moved) {
        if (d.edge.skip) normSkips(d.edge.skip.s);
        if (d.edge.trim) normSections(d.edge.t);
        record(d.before);
        changed();
      }
    } else if (d.kind === "select") {
      const nw = S.sections[S.secIdx];
      if (d.moved && nw && nw.b - nw.a > 0.01) {
        normSections((nw.a + nw.b) / 2);
        record(d.before);
        changed();
        if (d.add) status(`${S.sections.length} sections. ${S.trimMode === "keep" ? "They'll be joined in order." : "They'll all be cut out."}`);
      } else {
        S.sections = d.base;
        const k = secAt(t);
        if (k >= 0) S.secIdx = k;
        seek(t);
        syncReadouts();
        staticDirty = true;
      }
    } else if (d.kind === "noise") {
      const n = S.sound.noise;
      if (!n || n.b - n.a < 0.3) { S.sound.noise = null; staticDirty = true; status("That's too short to learn from. Drag across at least a third of a second.", "warn"); }
      else {
        markNoise(false);
        record(d.before);
        // marking noise is asking to have it removed
        const xs = soundTargets(), start = xs.length && !xs.some((x) => x.fx && x.fx.nr);
        if (start) for (const x of xs) setFxOf(x, { ...x.fx, nr: 50 });
        changed();
        playAgain();
        status(`Noise marked from ${fmt(n.a, 1)} to ${fmt(n.b, 1)}. ` + (start ? "Noise cleanup is on at 50 %." : "Noise cleanup now learns from it."));
      }
    } else if (d.kind === "pan") {
      wave.style.cursor = "grab";
      if (!d.moved) {
        seek(t);
        const s = songAt(t);
        if (s && s.id !== S.active) selectSong(s.id);
      }
    } else if (d.kind === "create") {
      if (d.song) { record(d.before); changed(); status(`Added a song from ${fmt(d.song.start)} to ${fmt(d.song.end)}`); }
    }
    requestDraw();
  }
  wave.addEventListener("pointerup", endDrag);
  wave.addEventListener("pointercancel", endDrag);
  wave.addEventListener("pointerleave", () => {
    if (mixing()) { MX.leave(); return; }
    if (drag) return;
    S.hoverT = null; $("hoverTime").textContent = "";
    if (hoverEdge) { hoverEdge = null; staticDirty = true; }
    if (hoverChip != null) { hoverChip = null; wave.title = ""; staticDirty = true; }
    requestDraw();
  });
  wave.addEventListener("contextmenu", (e) => { if (mixing()) MX.contextmenu(e); });
  wave.addEventListener("dblclick", (e) => {
    if (mixing()) { MX.dblclick(e); return; }
    if (!S.buf) return;
    const t = xToT(localX(e));
    if (S.mode === "split") { const s = songAt(t); if (s) { selectSong(s.id); zoomTo(s.start, s.end); } }
  });
  wave.addEventListener("wheel", (e) => {
    if (!isOpen()) return;
    e.preventDefault();
    if (mixing() && MX.wheel(e)) return;
    const span = S.view.t1 - S.view.t0;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const dpx = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode ? 30 : 1);
      setView(S.view.t0 + (dpx / W) * span, S.view.t1 + (dpx / W) * span);
    } else {
      const dy = e.deltaY * (e.deltaMode ? 30 : 1);
      zoomBy(Math.pow(1.0018, dy), xToT(localX(e)));
    }
  }, { passive: false });

  // overview: click / drag to move the view, wheel to zoom
  let ovDrag = null;
  ov.addEventListener("pointerdown", (e) => {
    if (!isOpen()) return;
    ov.setPointerCapture(e.pointerId);
    const x = e.clientX - ov.getBoundingClientRect().left, t = (x / OW) * dur(), span = S.view.t1 - S.view.t0;
    if (t < S.view.t0 || t > S.view.t1) setView(t - span / 2, t + span / 2);
    ovDrag = { off: t - S.view.t0 };
  });
  ov.addEventListener("pointermove", (e) => {
    if (!ovDrag) return;
    const x = e.clientX - ov.getBoundingClientRect().left, t = (x / OW) * dur(), span = S.view.t1 - S.view.t0;
    setView(t - ovDrag.off, t - ovDrag.off + span);
  });
  ov.addEventListener("pointerup", () => { ovDrag = null; });
  ov.addEventListener("wheel", (e) => {
    if (!isOpen()) return;
    e.preventDefault();
    zoomBy(Math.pow(1.0018, e.deltaY * (e.deltaMode ? 30 : 1)), (((e.clientX - ov.getBoundingClientRect().left) / OW) * dur()));
  }, { passive: false });

  /* ========================================================== find songs */
  async function findSongs(opt = {}) {
    if (!S.buf) return;
    stopPlay();
    const count = parseInt($("optCount").value, 10);
    busy("Finding songs", "Listening for gaps and changes in the sound…", { progress: true, cancel: true });
    try {
      S.feat = await TS.analyze(S.long || S.buf, S.prep, busyProgress, () => BUSY.cancelled);
      const r = TS.detect(S.prep, S.feat, { count: count > 0 ? count : null, minLen: +$("optMin").value, sensitivity: +$("optSens").value });
      if (!opt.initial) record();
      S.songs = r.songs.map((s) => newSong(s.start, s.end));
      S.active = S.songs.length ? S.songs[0].id : null;
      if (compact.matches) choosePanel("songs");
      unbusy();
      changed();
      const n = S.songs.length;
      const how = count > 0 ? "" : " (guessed — enter the real number under Find songs if it's off)";
      status(n > 1 ? `Found ${n} songs${how}. Check each cut with the ⇤ ⇥ buttons, then export.` : "Couldn't find any song breaks. Try a higher sensitivity, or enter how many songs there are.");
    } catch (e) {
      unbusy();
      if (e.message === "cancelled") status("Stopped looking for songs.");
      else status("Song detection failed: " + e.message, "warn");
    }
  }

  function applyMarks(marks, label) {
    if (!S.buf) return;
    const songs = TS.fromMarks(S.prep, marks, { snap: $("optSnap").checked });
    if (!songs.length) { status("None of those times fall inside this recording.", "warn"); return; }
    record();
    S.songs = songs.map((s) => newSong(s.start, s.end, TS.cleanTitle(s.title)));
    S.active = S.songs[0].id;
    if (S.mode !== "split") setMode("split", true);
    if (compact.matches) choosePanel("songs");
    changed();
    status(`Made ${S.songs.length} songs from the ${label}.`);
  }

  // track list dialog
  let tlParsed = null;
  function tlUpdate() {
    tlParsed = TS.parseTracklist($("tlText").value, dur());
    const p = tlParsed, prev = $("tlPreview"), apply = $("tlApply");
    $("tlKindRow").hidden = !p.items.length;
    if (p.items.length) {
      document.querySelector(`input[name=tlkind][value=${p.kind}]`).checked = true;
      const first = p.items[0], last = p.items[p.items.length - 1];
      prev.textContent = `${p.items.length} songs: “${first.title || "untitled"}” … “${last.title || "untitled"}”.`;
      prev.className = "note ok";
      apply.disabled = p.items.length < 1;
    } else if (p.titles.length) {
      prev.textContent = S.songs.length
        ? `${p.titles.length} names, no times — they'll rename your ${S.songs.length} songs in order.`
        : `${p.titles.length} names but no times, and there are no songs to rename yet. Run Find songs first.`;
      prev.className = "note";
      apply.disabled = !S.songs.length;
    } else {
      prev.textContent = "Nothing recognised yet.";
      prev.className = "note";
      apply.disabled = true;
    }
  }
  $("tlText").addEventListener("input", tlUpdate);
  $("btnTracklist").onclick = () => {
    if (!$("tlText").value && S.src && S.src.description) {
      const p = TS.parseTracklist(S.src.description, dur());
      if (p.items.length >= 2) $("tlText").value = S.src.description.split(/\r?\n/).filter((l) => /\d:\d\d/.test(l)).join("\n");
    }
    tlUpdate();
    $("dlgTracklist").showModal();
  };
  $("dlgTracklist").addEventListener("close", () => {
    if ($("dlgTracklist").returnValue !== "apply" || !tlParsed) return;
    const p = tlParsed;
    if (p.items.length) {
      const kind = document.querySelector("input[name=tlkind]:checked").value;
      applyMarks(TS.marksFromItems(p.items, kind), "track list");
    } else if (p.titles.length && S.songs.length) {
      record();
      S.songs.forEach((s, i) => { if (p.titles[i]) { s.title = p.titles[i]; s.auto = false; } });
      changed();
      status(`Renamed ${Math.min(p.titles.length, S.songs.length)} songs.`);
    }
  });
  $("btnChapters").onclick = () => {
    if (S.src && S.src.chapters && S.src.chapters.length) applyMarks(S.src.chapters.map((c) => ({ start: c.start, end: c.end, title: c.title })), "video's chapters");
  };

  /* ========================================================= send to mix */
  // What goes into Edit & mix from this recording: the checked songs or else all of them, or the parts of the result.
  function toSend() {
    if (!S.buf || !S.prep) return [];
    const title = S.src.title || S.src.name || "Untitled", part = (k, n) => (n > 1 ? `${k + 1} · ${title}` : title);
    if (S.tab === "split" && S.songs.length) return exportSongs().map((s) => ({ name: s.auto ? part(songIdx(s.id), S.songs.length) : s.title, a: s.start, b: s.end, ranges: songRanges(s), fx: s.fx }));
    const same = (p) => S.songs.find((s) => !s.auto && Math.abs(s.start - p.a) < 0.05 && Math.abs(s.end - p.b) < 0.05);
    return resultParts().map((p, k, l) => ({ name: (same(p) || { title: part(k, l.length) }).title, a: p.a, b: p.b, ranges: p.ranges, fx: p.fx }));
  }
  function sendToMix() {
    const { projectAudio: kept } = S;
    return MX.receive({ src: S.src, long: S.long, chans: S.chans, sr: S.buf && S.buf.sampleRate, dur: recDur(), prep: S.prep, blob: S.blob, aid: kept && S.projectId, size: kept && kept.size },
      toSend(), { xf: S.tab === "trim" ? S.sound.xf : 0, match: S.sound.match });
  }
  // how an empty mix offers it
  function offer() {
    const n = toSend().length;
    return !n ? "" : n === 1 ? "Use the open recording" : `Use the ${n} ${S.tab === "split" ? "songs" : "parts"} from the open recording`;
  }

  /* ============================================================== export */
  // ------------------------------------------- saving without the helper
  // An installed offline copy has no helper, but Edge and Chrome can write into a
  // folder the user picks once (File System Access API). The choice is remembered.
  const localDir = { handle: null, supported: typeof window.showDirectoryPicker === "function" };
  async function loadLocalDir() {
    if (helper.on || !localDir.supported) return;
    try { localDir.handle = (await TBHistory.kvGet("outdir")) || null; } catch (e) { localDir.handle = null; }
    syncExport();
  }
  async function pickLocalDir() {
    try {
      const h = await window.showDirectoryPicker({ id: "trimbench-out", mode: "readwrite", startIn: "music" });
      localDir.handle = h;
      await TBHistory.kvSet("outdir", h);
      syncExport();
      status(`Songs will be saved in the folder "${h.name}".`);
    } catch (e) {
      if (e.name !== "AbortError") status("Couldn't use that folder: " + e.message, "warn");
    }
  }
  async function localDirReady() {
    const h = localDir.handle;
    if (!h) return false;
    if ((await h.queryPermission({ mode: "readwrite" })) === "granted") return true;
    return (await h.requestPermission({ mode: "readwrite" })) === "granted";
  }
  async function writeLocal(sub, name, blob) {
    const dir = sub ? await localDir.handle.getDirectoryHandle(sub, { create: true }) : localDir.handle;
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
  }

  function exportPlan(only) {
    const artist = $("tagArtist").value.trim(), album = $("tagAlbum").value.trim(), year = $("tagYear").value.trim();
    if (mixing()) return [{ id: null, name: safeName(album, "My mix"), job: MX.job(), tags: { title: album || "My mix", artist, album, year } }];
    if (S.mode === "trim") {
      const base = safeName(album || (S.src && S.src.title) || "audio", "audio");
      return [{ id: null, name: base + " (trim)", job: resultJob(), tags: { title: album || (S.src && S.src.title) || "", artist, album, year } }];
    }
    // Row exports keep their album number even when a different subset is checked.
    const on = only == null ? exportSongs() : S.songs;
    let list = on.map((s, i) => ({ s, n: i + 1 }));
    if (only != null) list = list.filter(({ s }) => s.id === only);
    const total = on.length;
    return list.map(({ s, n }) => ({
      id: s.id, name: `${pad2(n)} - ${safeName(s.title, "Track " + pad2(n))}`, job: songJob(s),
      tags: { title: s.title, artist, album, year, track: n, total },
    }));
  }

  async function runExport(opts = {}) {
    const mix = mixing(), mixId = MX.X.id, split = S.mode === "split"; // another tab, or another mix, may be open by the time it's done
    if (S.exporting || (mix ? !MX.has() : !S.buf)) return;
    const plan = exportPlan(opts.only);
    if (!plan.length || (mix && !plan[0].job.jb.total)) return;
    const totalSeconds = plan.reduce((sum, item) => {
      const spec = makeSpec(item.job);
      return sum + spec.total / spec.src.sr;
    }, 0);
    if (totalSeconds < 0.05) return;
    const fv = $("optFormat").value, [ext, rate] = fv.split("-"), isMp3 = ext === "mp3", kbps = +rate || 0;
    if (isMp3 && !window.lamejs) { status("The MP3 encoder is missing. Choose another format in Export.", "warn"); return; }
    // Return to editing immediately. Progress and cancellation stay in the toolbar,
    // including when a song was exported directly from its row or from History.
    S.exporting = true;
    $("dlgExport").close();
    $("btnShowExport").hidden = true;
    const cancel = $("btnCancelExport");
    cancel.hidden = cancel.disabled = false;
    $("exportPercent").textContent = "0%";
    let cancelled = false, useLocal = false;
    note("");
    const folder = exportFolder(), files = [], workers = [], hosts = [];
    cancel.onclick = () => {
      cancelled = true;
      cancel.disabled = true;
      status("Cancelling export…");
      for (const w of [...workers, ...hosts]) w.terminate();
    };
    const prog = new Map();
    let done = 0;
    const showProg = () => {
      if (cancelled) return;
      let p = done;
      for (const v of prog.values()) p += v;
      sprog(p / plan.length);
      $("exportPercent").textContent = Math.floor(100 * p / plan.length) + "%";
      status(plan.length > 1 ? `Exporting… ${done} of ${plan.length} songs done` : "Exporting…");
    };
    try {
      // Request folder access while the click still counts as a user action.
      if (!helper.on && localDir.handle) {
        try { useLocal = await localDirReady(); } catch (e) { useLocal = false; }
        if (cancelled) throw new Error("cancelled");
        if (!useLocal) status("Folder access denied. Saving to Downloads.", "warn");
      }
      // several songs encode at once in background workers (falls back to one at a time)
      let lanes = 1;
      if (ext === "m4a") lanes = Math.min(2, plan.length); // the browser encodes M4A in the background itself
      if (isMp3 || ext === "flac") {
        const want = clamp((navigator.hardwareConcurrency || 2) - 1, 1, 4);
        for (let i = 0; i < Math.min(want, plan.length); i++) {
          const w = await (isMp3 ? TE.mp3Worker(window.lamejs.toString()) : TF.flacWorker());
          if (!w) break;
          workers.push(w);
        }
        lanes = Math.max(1, workers.length);
      }
      // effects take a while to work out, so then every song gets its own sound engine
      const heavy = mix || plan.some((it) => it.job.parts.some((p) => effects(p.fx)));
      if (heavy && plan.length > 1) {
        if (ext === "wav") lanes = clamp((navigator.hardwareConcurrency || 2) - 1, 1, Math.min(3, plan.length));
        for (let i = 0; i < lanes; i++) { const h = await D.open(); if (!h.worker) break; hosts.push(h); }
      }
      const queue = plan.slice();
      const handle = async (it, worker, host) => {
        const fname = it.name + "." + ext;
        if (it.id != null) rowState(it.id, "…");
        prog.set(it, 0);
        showProg();
        await sleep(0);
        const showP = (p) => { prog.set(it, p); showProg(); if (it.id != null) rowState(it.id, Math.round(p * 100) + "%"); };
        const half = heavy ? 0.5 : 0; // with effects, working out the sound is about half the job
        const seg = await renderJob(it.job, () => !cancelled, host, half ? (p) => showP(p * half) : null);
        const onP = (p) => showP(half + p * (1 - half));
        const blob = ext === "wav" ? TE.wav(seg, it.tags)
          : ext === "m4a" ? await TF.m4a(seg, kbps, it.tags, onP, () => cancelled)
          : ext === "flac" ? (worker ? await worker.encode(seg, it.tags, onP) : new Blob(TF.flac(seg, it.tags, onP), { type: "audio/flac" }))
          : worker ? await worker.encode(seg, kbps, it.tags, onP)
            : await TE.mp3(seg, kbps, it.tags, onP, () => cancelled);
        if (cancelled) throw new Error("cancelled");
        if (helper.on) {
          const q = `?folder=${encodeURIComponent(split ? folder : "")}&name=${encodeURIComponent(fname)}`;
          await api("/api/save" + q, { body: blob });
          lastFolder = split ? folder : "";
        } else if (useLocal) {
          await writeLocal(split ? folder : "", fname, blob);
        } else {
          files.push({ name: fname, blob, order: plan.indexOf(it) });
        }
        prog.delete(it);
        done++;
        showProg();
        if (it.id != null) rowState(it.id, '<svg><use href="#i-check"/></svg>');
      };
      await Promise.all(Array.from({ length: lanes }, async (_, k) => {
        while (queue.length && !cancelled) {
          try { await handle(queue.shift(), workers[k], hosts[k]); }
          catch (e) { cancelled = true; throw e; }
        }
      }));
      if (cancelled) throw new Error("cancelled");
      if (!helper.on && !useLocal) {
        files.sort((a, b) => a.order - b.order);
        if (files.length === 1) download(files[0].blob, files[0].name);
        else {
          status("Packing the zip…");
          const entries = [];
          for (const f of files) {
            entries.push({ name: folder + "/" + f.name, data: new Uint8Array(await f.blob.arrayBuffer()) });
            if (cancelled) throw new Error("cancelled");
          }
          download(TE.zip(entries), folder + ".zip");
        }
      }
      if (!mix || MX.X.id === mixId) (mix === mixing() ? S : aside).dirty = false;
      if (mix) MX.setExported(mixId).catch(() => {}); else { S.projectExported = Date.now(); saveProject(); }
      const sub = split ? "\\" + folder : "";
      const where = helper.on ? shortPath(helper.status.output_dir + sub) : useLocal ? `the folder "${localDir.handle.name}${sub}"` : "your Downloads folder";
      const what = plan.length === 1 ? `"${plan[0].name}.${ext}"` : `${plan.length} songs`;
      status(`Exported ${what} to ${where}`);
      note(`Saved ${what} to ${where}.`, "ok");
      $("btnOpenFolder").hidden = !helper.on;
    } catch (e) {
      if (e.message === "cancelled") { status("Export cancelled"); note("Export cancelled. Files already saved were kept."); }
      else { status("Export failed: " + e.message, "warn"); note("Export failed: " + e.message, "warn"); }
    } finally {
      for (const w of [...workers, ...hosts]) w.terminate();
      for (const item of prog.keys()) if (item.id != null) rowState(item.id, "");
      S.exporting = false;
      sprog(null);
      cancel.onclick = null;
      cancel.hidden = true;
      $("btnShowExport").hidden = false;
      syncExport();
    }
  }
  let lastFolder = "";
  function note(msg, kind) { const el = $("exportNote"); el.textContent = msg; el.className = "note" + (kind ? " " + kind : ""); }
  function download(blob, name) {
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }
  async function openFolder(folder) {
    try { await api("/api/open-folder", { json: { folder: folder == null ? lastFolder : folder } }); }
    catch (e) { status("Couldn't open the folder: " + e.message, "warn"); }
  }
  async function chooseFolder() {
    status("Choose a folder in the window that just opened…");
    try {
      const r = await api("/api/choose-folder", { json: {} });
      helper.status.output_dir = r.output_dir;
      syncExport();
      status(r.changed ? "Songs will be saved under " + r.output_dir : "Export folder unchanged");
    } catch (e) { status("Couldn't change the folder: " + e.message, "warn"); }
  }
  async function keepSource() {
    if (!S.src || !S.src.media) return;
    try {
      const r = await api("/api/keep-source", { json: { media: S.src.media, folder: exportFolder(), name: S.src.title || "source" } });
      status("Saved the downloaded audio to " + r.path);
      lastFolder = exportFolder();
      $("btnOpenFolder").hidden = false;
    } catch (e) { status("Couldn't save it: " + e.message, "warn"); }
  }

  /* ============================================================== wiring */
  const chooseFile = () => { if (mixing()) MX.pickFiles(); else $("fileInput").click(); };
  $("btnOpen").onclick = $("wOpen").onclick = chooseFile;
  $("fileInput").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; openFile(f); };
  $("wDemo").onclick = loadDemo;
  $("wMix").onclick = () => { setMode("mix"); if (!MX.isOpen()) MX.demoMix(); };
  $("wHistory").onclick = showHistory;
  $("urlForm").onsubmit = (e) => { e.preventDefault(); fetchUrl($("urlInput").value); };
  $("modeSplit").onclick = () => { setMode("split"); if (S.buf && !S.songs.length) status("Use Find songs to detect the songs, or paste a track list."); };
  $("modeTrim").onclick = () => setMode("trim");
  $("modeMix").onclick = () => setMode("mix");
  $("btnSongsToMix").onclick = $("btnSecsToMix").onclick = sendToMix;
  $("trimKeep").onclick = () => setTrimMode("keep");
  $("trimDel").onclick = () => setTrimMode("delete");
  $("btnUndo").onclick = undo;
  $("btnRedo").onclick = redo;
  $("btnPlay").onclick = togglePlay;
  $("btnLoop").onclick = toggleLoop;
  $("btnBefore").onclick = toggleBefore;
  $("btnTrimQuiet").onclick = trimSilentEdges;
  $("btnTime").onclick = () => {
    const field = $("jumpTime");
    field.value = fmt(S.playhead);
    field.setCustomValidity("");
    $("timeHint").textContent = "Enter seconds or h:mm:ss.sss, up to " + fmt(mixing() ? MX.length() : dur());
    $("dlgTime").showModal();
    field.select();
  };
  $("closeTime").onclick = () => $("dlgTime").close();
  $("jumpTime").oninput = (e) => e.target.setCustomValidity("");
  $("timeForm").onsubmit = (e) => {
    e.preventDefault();
    const field = $("jumpTime"), text = field.value.trim(), t = parseTime(text);
    const end = mixing() ? MX.length() : dur();
    if (!/^\d+(?::[0-5]?\d){0,2}(?:[.,]\d+)?$/.test(text) || t == null || t > end + 0.0005) {
      field.setCustomValidity("Enter a time between 0:00 and " + fmt(end) + ".");
      field.reportValidity();
      return;
    }
    $("dlgTime").close();
    if (t >= end) stopPlay();
    seek(Math.min(end, t));
    reveal(S.playhead, S.playhead);
  };
  $("btnStop").onclick = () => { stopPlay(); };
  $("btnHome").onclick = () => { seek(0); setView(0, S.view.t1 - S.view.t0); };
  $("btnSetIn").onclick = () => (mixing() ? MX.trimHere("a") : setStartHere());
  $("btnSetOut").onclick = () => (mixing() ? MX.trimHere("b") : setEndHere());
  $("btnSplitHere").onclick = () => (mixing() ? MX.splitHere() : splitHere());
  $("btnMerge").onclick = mergeNext;
  $("btnJoin").onclick = joinNext;
  $("btnAddSec").onclick = addSection;
  $("btnRemove").onclick = removeChecked;
  $("chkAll").onchange = checkAll;
  $("btnZoomIn").onclick = () => zoomBy(0.5);
  $("btnZoomOut").onclick = () => zoomBy(2);
  const showAll = () => (mixing() ? MX.fit() : setView(0, dur()));
  $("btnZoomFit").onclick = showAll;
  $("btnZoomSel").onclick = () => { const s = activeSong(); if (mixing()) MX.zoomSel(); else if (S.mode === "split" && s) zoomTo(s.start, s.end); else if (S.mode === "trim") zoomTo(curSec().a, curSec().b); };
  $("btnFind").onclick = () => findSongs();
  const playSection = (q) => playJob(() => sectionJob(q));
  $("btnPlaySel").onclick = () => playSection(curSec());
  $("btnPlayResult").onclick = () => playJob(resultJob);
  $("btnSelAll").onclick = () => { record(); S.sections = [{ a: 0, b: dur(), n: 0 }]; S.secIdx = 0; changed(); };
  $("btnShowExport").onclick = () => {
    if (S.exporting) return;
    note("");
    syncExport();
    $("dlgExport").showModal();
  };
  $("closeExport").onclick = () => $("dlgExport").close();
  $("btnExport").onclick = () => {
    if (mixing() && MX.overTime() && MX.X.mix.warnTime &&
        !confirm("This routine is " + fmt(MX.outputLength() - MX.X.mix.target, 2) + " over its target. Export anyway?")) return;
    runExport();
  };
  $("btnHistory").onclick = showHistory;
  $("historySearch").addEventListener("input", renderHistory);
  $("historyClear").onclick = async () => {
    if (!confirm("Remove everything from History including named snapshots? Downloaded projects and exports are kept.")) return;
    await TBHistory.clear();
    S.projectId = null;
    MX.forget();
    showSaveState();
    renderHistory();
    refreshRecent();
  };
  // opens this recording's folder once something was saved there, otherwise the main export folder
  $("btnOpenFolder").onclick = () => openFolder(S.buf && S.mode === "split" ? exportFolder() : lastFolder);
  $("destChange").onclick = () => (helper.on ? chooseFolder() : pickLocalDir());
  // sections table (trim & combine)
  const secBody = $("secBody");
  secBody.addEventListener("click", (e) => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    const i = +tr.dataset.i, btn = e.target.closest("button");
    if (btn && btn.dataset.act === "del") { removeSection(i); return; }
    if (btn && (btn.dataset.act === "up" || btn.dataset.act === "down")) { moveSection(i, secNum(i) - 1 + (btn.dataset.act === "up" ? -1 : 1)); return; }
    if (btn && btn.dataset.act === "play") { S.secIdx = i; playSection(S.sections[i]); syncReadouts(); staticDirty = true; requestDraw(); return; }
    if (!e.target.matches("input") && S.secIdx !== i) { S.secIdx = i; syncReadouts(); reveal(S.sections[i].a, S.sections[i].b); staticDirty = true; requestDraw(); }
  });
  secBody.addEventListener("change", (e) => {
    const tr = e.target.closest("tr");
    if (!tr || !e.target.matches("input")) return;
    const i = +tr.dataset.i, v = parseTime(e.target.value);
    if (v == null || !S.buf) { syncReadouts(); return; }
    record();
    setSecEdge(i, e.target.dataset.edge, v);
    S.secIdx = i;
    normSections(S.sections[i] ? (S.sections[i].a + S.sections[i].b) / 2 : null);
    changed();
  });
  secBody.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input")) e.target.blur(); });
  // drag a row by its grip to change the play order
  secBody.addEventListener("pointerdown", (e) => {
    const g = e.target.closest(".grip");
    if (!g || e.button !== 0) return;
    e.preventDefault();
    const tr = g.closest("tr"), i = +tr.dataset.i, rows = [...secBody.rows], from = rows.indexOf(tr);
    let to = from;
    g.setPointerCapture(e.pointerId);
    tr.classList.add("dragging");
    const mv = (ev) => {
      let slot = rows.length; // insert before this row
      for (let j = 0; j < rows.length; j++) { const r = rows[j].getBoundingClientRect(); if (ev.clientY < r.top + r.height / 2) { slot = j; break; } }
      to = slot > from ? slot - 1 : slot;
      rows.forEach((r, k) => {
        r.classList.toggle("drop-before", to !== from && k === slot);
        r.classList.toggle("drop-after", to !== from && slot === rows.length && k === rows.length - 1);
      });
    };
    const up = () => {
      g.removeEventListener("pointermove", mv); g.removeEventListener("pointerup", up); g.removeEventListener("pointercancel", up);
      rows.forEach((r) => r.classList.remove("drop-before", "drop-after", "dragging"));
      if (to !== from) moveSection(i, to);
    };
    g.addEventListener("pointermove", mv); g.addEventListener("pointerup", up); g.addEventListener("pointercancel", up);
  });
  for (const id of ["tagArtist", "tagAlbum", "tagYear"]) $(id).addEventListener("input", () => { syncExport(); if (mixing()) { MX.renderBar(); MX.saveSoon(); } else scheduleSave(); });
  $("optFormat").onchange = $("optFade").onchange = updateExportPrefs;
  $("optMin").onchange = () => { PREFS.minLen = $("optMin").value; savePrefs(); };
  $("optSens").oninput = () => { PREFS.sens = +$("optSens").value; savePrefs(); };
  $("optSnap").onchange = () => { PREFS.snap = $("optSnap").checked; savePrefs(); };
  $("optCount").addEventListener("input", () => { $("sensWrap").style.opacity = $("optCount").value ? 0.4 : 1; scheduleSave(); });
  $("optCount").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); findSongs(); } });

  // menu
  const menu = $("menu");
  function closeMenu() { menu.hidden = true; $("btnMenu").setAttribute("aria-expanded", "false"); }
  $("btnMenu").onclick = (e) => {
    e.stopPropagation();
    if (!menu.hidden) { closeMenu(); return; }
    for (const b of menu.querySelectorAll("[data-needs]")) {
      const needs = b.dataset.needs.split(" ");
      b.disabled = (needs.includes("helper") && !helper.on) || (needs.includes("source-yt") && !(S.src && S.src.media)) ||
        (needs.includes("folder") && !helper.on && !localDir.supported);
    }
    menu.hidden = false;
    $("btnMenu").setAttribute("aria-expanded", "true");
  };
  document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
  menu.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    closeMenu();
    const cmd = b.dataset.cmd;
    if (cmd === "open") chooseFile();
    else if (cmd === "demo") { if (mixing()) MX.demoMix(); else loadDemo(); }
    else if (cmd === "keep-source") keepSource();
    else if (cmd === "open-folder") openFolder("");
    else if (cmd === "choose-folder") { if (helper.on) chooseFolder(); else pickLocalDir(); }
    else if (cmd === "update-ytdlp") updateYtdlp();
    else if (cmd === "theme") cycleTheme();
    else if (cmd === "keys") showKeys();
    else if (cmd === "about") $("dlgAbout").showModal();
  });

  // the focus goes to the Close button at the end of the list, so scroll back to the start
  function showKeys() { $("dlgKeys").showModal(); $("dlgKeys").scrollTop = 0; }

  // theme
  const THEMES = ["dark", "light", "system"], THEME_NAMES = { dark: "Dark", light: "Light", system: "Match Windows" };
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    $("themeName").textContent = THEME_NAMES[t];
    readColors();
    staticDirty = ovDirty = true;
    if (S.buf) renderTable();
    if (mixing()) MX.renderBin();
    requestDraw();
  }
  function cycleTheme() {
    PREFS.theme = THEMES[(THEMES.indexOf(PREFS.theme) + 1) % THEMES.length];
    savePrefs();
    applyTheme(PREFS.theme);
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (PREFS.theme === "system") applyTheme("system"); });

  // A window taller or wider than the screen hides part of the editor.
  // Trim Bench runs in its own app window, which a page may resize; in a normal tab this does nothing.
  function fitWindow() {
    const sc = window.screen, aw = sc.availWidth, ah = sc.availHeight;
    const al = sc.availLeft || 0, at = sc.availTop || 0;
    const w = window.outerWidth, h = window.outerHeight, x = window.screenX, y = window.screenY;
    if (!aw || !ah || !w || !h) return;
    const slack = 24; // maximized windows hang a few pixels past the edges
    const tooBig = w > aw + slack || h > ah + slack;
    const offBottom = y + h > at + ah + slack, offRight = x + w > al + aw + slack;
    if (!tooBig && !offBottom && !offRight) return;
    try {
      const nw = Math.min(w, aw), nh = Math.min(h, ah);
      window.resizeTo(nw, nh);
      window.moveTo(Math.max(al, Math.min(x, al + aw - nw)), Math.max(at, Math.min(y, at + ah - nh)));
    } catch (e) { /* not allowed here */ }
  }

  // splitter
  const splitter = $("splitter");
  // the stylesheet also caps the panels to the window (100vh - 320px), so a short window never cuts them off
  function setPanelH(h, fitNow) {
    h = clamp(h, 170, fitNow ? Math.max(170, window.innerHeight - 320) : 900);
    document.documentElement.style.setProperty("--panel-h", h + "px");
    return h;
  }
  splitter.addEventListener("pointerdown", (e) => {
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add("drag");
    const y0 = e.clientY, h0 = $("panels").getBoundingClientRect().height;
    const mv = (ev) => { PREFS.panelH = setPanelH(h0 - (ev.clientY - y0), true); };
    const up = () => { splitter.classList.remove("drag"); splitter.removeEventListener("pointermove", mv); splitter.removeEventListener("pointerup", up); savePrefs(); };
    splitter.addEventListener("pointermove", mv);
    splitter.addEventListener("pointerup", up);
  });

  // drag & drop anywhere
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { dragDepth++; $("dropHint").hidden = false; } });
  window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("dropHint").hidden = true; });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    $("dropHint").hidden = true;
    if ($("dlgRoutine").open || $("dlgForm").open) return;
    const fs = [...e.dataTransfer.files], where = mixing() ? MX.dropAt(e) : null;
    if (fs.length > 1 && !S.buf && !MX.isOpen()) MX.addFiles(fs, { arrange: true });
    else if (fs.length) { if (mixing()) MX.addFiles(fs, { where }); else openFile(fs[0]); }
    else {
      const txt = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
      if (txt && /^https?:\/\//.test(txt.trim())) fetchUrl(txt.trim());
    }
  });

  // Keep keyboard navigation on controls without retriggering a mouse-clicked
  // action when the next Space or Enter is meant for playback.
  let tabNavigation = false;
  document.addEventListener("pointerdown", () => { tabNavigation = false; }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Tab") tabNavigation = true;
    if (document.querySelector("dialog[open]")) return;
    const tag = (e.target.tagName || "").toLowerCase();
    const typing = tag === "input" && !["checkbox", "radio", "range"].includes(e.target.type) || tag === "textarea" || tag === "select";
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === "o") { e.preventDefault(); chooseFile(); return; }
    if (ctrl && e.key.toLowerCase() === "e") { e.preventDefault(); $("btnShowExport").click(); return; }
    if (ctrl && e.key.toLowerCase() === "s" && mixing() && MX.isOpen()) { e.preventDefault(); MX.savePortable(); return; }
    if (typing) { if (e.key === "Escape") e.target.blur(); return; }
    if (e.key === " " && e.target.type === "checkbox") return;
    if (tag === "button" && tabNavigation && (e.key === " " || e.key === "Enter")) return;
    if (ctrl && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (ctrl && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    if (ctrl && e.key.toLowerCase() === "l") { e.preventDefault(); if (helper.on) $("urlInput").focus(); else showYtDialog("standalone"); return; }
    if (ctrl && e.key.toLowerCase() === "h") { e.preventDefault(); showHistory(); return; }
    if (e.altKey && !ctrl && (e.key === "ArrowUp" || e.key === "ArrowDown") && S.buf && S.mode === "trim" && ordered()) {
      e.preventDefault();
      moveSection(S.secIdx, secNum(S.secIdx) - 1 + (e.key === "ArrowUp" ? -1 : 1));
      return;
    }
    const slides = e.target.type === "range" && /^(Arrow|Home|End|Page)/.test(e.key); // these move the slider
    if (mixing() && !slides && MX.key(e, ctrl)) return;
    if (ctrl || e.altKey) return;
    if (e.key === "?") { showKeys(); return; }
    if (!isOpen() || slides) return;
    const step = e.shiftKey ? 10 : 1, end = mixing() ? MX.length() : dur();
    switch (e.key) {
      case "g": case "G": $("btnTime").click(); break;
      case "l": case "L": if (!e.repeat) $("btnLoop").click(); break;
      case "b": case "B": if (!e.repeat) $("btnBefore").click(); break;
      case " ": e.preventDefault(); togglePlay(); break;
      case "Escape": if (marking) { markNoise(false); status("Marking cancelled."); } else stopPlay(); break;
      case "Enter": { const s = activeSong(); if (S.mode === "split" && s) { e.preventDefault(); playSong(s); } else if (S.mode === "trim") { e.preventDefault(); playJob(resultJob); } break; }
      case "Home": e.preventDefault(); seek(0); reveal(0, 0.01); break;
      case "End": e.preventDefault(); seek(end); reveal(end - 0.01, end); break;
      case "ArrowLeft": e.preventDefault(); seek(S.playhead - step); reveal(S.playhead, S.playhead); break;
      case "ArrowRight": e.preventDefault(); seek(S.playhead + step); reveal(S.playhead, S.playhead); break;
      case "ArrowUp": case "ArrowDown": {
        if (S.mode === "trim" && S.sections.length > 1) {
          e.preventDefault();
          const list = ordered() ? byPlay() : S.sections.map((q, i) => ({ q, i }));
          const k = clamp(list.findIndex((o) => o.i === S.secIdx) + (e.key === "ArrowUp" ? -1 : 1), 0, list.length - 1);
          S.secIdx = list[k].i;
          reveal(list[k].q.a, list[k].q.b);
          syncReadouts(); staticDirty = true; requestDraw();
          break;
        }
        if (S.mode !== "split" || !S.songs.length) break;
        e.preventDefault();
        let i = songIdx(S.active);
        i = clamp(i + (e.key === "ArrowUp" ? -1 : 1), 0, S.songs.length - 1);
        selectSong(S.songs[i].id, { reveal: true, seek: !P.plan });
        break;
      }
      case "[": setStartHere(); break;
      case "]": setEndHere(); break;
      case "s": case "S": splitHere(); break;
      case "m": case "M": if (S.mode === "split") mergeNext(); break;
      case "j": case "J": if (S.mode === "split") joinNext(); break;
      case "Delete":
        e.preventDefault();
        if (S.mode === "split") removeSong(); else removeSection(S.secIdx);
        break;
      case "+": case "=": zoomBy(0.5); break;
      case "-": case "_": zoomBy(2); break;
      case "f": case "F": case "0": showAll(); break;
      case "z": case "Z": $("btnZoomSel").click(); break;
      default: break;
    }
  });

  window.addEventListener("beforeunload", (e) => {
    const [rec, mix] = mixing() ? [aside, S] : [S, aside];
    if ((rec.dirty && S.buf) || (mix.dirty && MX.isOpen())) { e.preventDefault(); e.returnValue = ""; }
  });

  // helper heartbeat: the helper quits by itself once every window is closed
  if (helper.on) {
    const ping = () => api("/api/ping", { json: { client: CLIENT } }).catch(() => {});
    ping();
    setInterval(ping, 20000);
    window.addEventListener("pagehide", () => {
      try { navigator.sendBeacon(`/api/bye?client=${CLIENT}&token=${encodeURIComponent(helper.token)}`, new Blob([], { type: "text/plain" })); } catch (e) { /* ignore */ }
    });
  }

  /* ========================================================== Edit & mix */
  const MX = window.TBMixView({
    $, S, P, PREFS, RULER, AUDIO_MAX: HISTORY_AUDIO_MAX, clamp, sleep, fmt, fmtShort, plural, rgba, stripExt, savePrefs, status,
    busy, busyText, busyProgress, unbusy, loadAudio, fetchUrl, sendToMix, offer, prune, refreshRecent,
    record, changed, redraw, setMode, setTags, mixTags, syncExport, savingSoon, writeHistory, download, safeName,
    refresh() { syncReadouts(); redraw(); }, // the selection changed
    fresh() { // another mix takes over: no undo steps, no tags, back to the start
      if (mixing()) setBefore(false);
      const now = { view: { t0: 0, t1: 60 }, playhead: 0, dirty: false }, steps = { undo: [], redo: [] };
      if (mixing()) { Object.assign(S, now); Object.assign(hist, steps); updUndo(); setTags(); } else Object.assign(aside, now, steps, { tags: {} });
    },
    size: () => ({ W, H }), colours: () => C, hatch, columns, tToX, setView, zoomTo, reveal, seek,
    playJob, playAgain, stopPlay, startLoop, setBefore, parseTime, audioCtx, undo, dsp, dspFailed, once, loudness, learnNoise, knownLoud, hearing, setFxOf, edgeFade,
  });

  /* ================================================================ init */
  $("optFormat").value = PREFS.format;
  TF.m4aSupported().then((ok) => {
    if (ok) return;
    for (const o of [...$("optFormat").options]) if (o.value.startsWith("m4a")) o.remove();
    if (!$("optFormat").value) $("optFormat").value = "mp3-192";
    syncExport();
    if ($("dlgPresets").open) showPresets();
  });
  $("optFade").value = PREFS.fade;
  $("optMin").value = PREFS.minLen;
  $("optSens").value = PREFS.sens;
  $("optSnap").checked = PREFS.snap !== false;
  setPanelH(PREFS.panelH || 300);
  fitWindow();
  applyTheme(PREFS.theme);
  setMode("split", true);
  changed();
  new ResizeObserver(resize).observe($("wave"));
  resize();
  refreshHelper();
  loadLocalDir();
  refreshRecent();
  window.addEventListener("pagehide", () => { if (S.projectId) saveProject(); MX.save(); });
  status(helper.on ? "Ready — open a file or paste a YouTube link." : "Ready — open a file to start. Everything works offline; YouTube links need the helper.");
})();
