/* Trim Bench 2.0 — app shell: editor, song list, playback, YouTube, export. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const TS = window.TBSplit, TD = window.TBDemo, TE = window.TBEncode;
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
  const savePrefs = () => { try { localStorage.setItem("trimbench.prefs", JSON.stringify(PREFS)); } catch (e) { /* private mode */ } };

  /* ================================================================ helper */
  const helper = { token: (document.querySelector('meta[name="trim-bench-helper"]') || {}).content || "", on: false, status: null };
  helper.on = !!helper.token && /^https?:$/.test(location.protocol);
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
      el.textContent = "Standalone page";
      el.title = "Open Trim Bench with 'Trim Bench.pyw' to fetch YouTube links and save straight into a folder.";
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
  const S = {
    buf: null, chans: [], prep: null, feat: null, src: null,
    mode: "split", trimMode: "keep", sel: { a: 0, b: 0 },
    songs: [], active: null, nextId: 1,
    view: { t0: 0, t1: 1 }, playhead: 0, hoverT: null,
    dirty: false, exporting: false,
  };
  const dur = () => (S.buf ? S.buf.duration : 0);
  const songIdx = (id) => S.songs.findIndex((s) => s.id === id);
  const activeSong = () => S.songs.find((s) => s.id === S.active) || null;
  const songAt = (t) => S.songs.find((s) => t >= s.start && t < s.end) || null;
  function newSong(start, end, title) {
    return { id: S.nextId++, start, end, title: title || "", auto: !title, on: true };
  }
  function tidy() {
    S.songs.sort((a, b) => a.start - b.start);
    let n = 0;
    for (const s of S.songs) { n++; if (s.auto || !s.title) { s.auto = true; s.title = "Track " + pad2(n); } }
    if (S.active != null && songIdx(S.active) < 0) S.active = S.songs.length ? S.songs[0].id : null;
  }

  /* ------------------------------------------------------------ undo/redo */
  const hist = { undo: [], redo: [] };
  const snapshot = () => JSON.stringify({ songs: S.songs, sel: S.sel, active: S.active, trimMode: S.trimMode });
  function record(before) {
    hist.undo.push(before || snapshot());
    if (hist.undo.length > 300) hist.undo.shift();
    hist.redo.length = 0;
    S.dirty = true;
    updUndo();
  }
  function restore(json) {
    const o = JSON.parse(json);
    S.songs = o.songs; S.sel = o.sel; S.active = o.active; S.trimMode = o.trimMode;
    for (const s of S.songs) S.nextId = Math.max(S.nextId, s.id + 1);
    changed();
  }
  function undo() { if (!hist.undo.length) return; hist.redo.push(snapshot()); restore(hist.undo.pop()); updUndo(); status("Undone"); }
  function redo() { if (!hist.redo.length) return; hist.undo.push(snapshot()); restore(hist.redo.pop()); updUndo(); status("Redone"); }
  function updUndo() { $("btnUndo").disabled = !hist.undo.length; $("btnRedo").disabled = !hist.redo.length; }

  /* ===================================================== status and busy */
  function status(msg, kind) {
    const el = $("statusMsg");
    el.textContent = msg;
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
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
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

  async function openFile(file) {
    if (!file) return;
    stopPlay();
    busy("Opening " + file.name, "Reading the file…");
    try {
      const ab = await file.arrayBuffer();
      busyText("Decoding audio", file.name);
      let buf;
      try { buf = await decode(ab); }
      catch (e) { throw new Error(`Couldn't decode "${file.name}". This browser can't read its audio — try an MP3, M4A, WAV, FLAC, OGG or MP4 file.`); }
      await adopt(buf, { kind: "file", name: file.name, title: stripExt(file.name) });
    } catch (e) {
      unbusy();
      status(e.message, "warn");
    }
  }

  async function loadDemo() {
    stopPlay();
    busy("Building the demo compilation", "Five short instrumentals joined like a typical upload…");
    await sleep(30);
    try {
      const d = TD.generate();
      const buf = audioCtx().createBuffer(2, d.length, d.sampleRate);
      buf.copyToChannel(d.channels[0], 0);
      buf.copyToChannel(d.channels[1], 1);
      await adopt(buf, { kind: "demo", name: "demo", title: "Demo compilation", artist: "Trim Bench", album: "Demo compilation", sub: "Generated · 5 songs with gaps, a crossfade and a quiet breakdown" });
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

  async function adopt(buf, src) {
    stopPlay();
    S.buf = buf; S.src = src; S.prep = null; S.feat = null;
    S.chans = [];
    for (let c = 0; c < buf.numberOfChannels; c++) S.chans.push(buf.getChannelData(c));
    S.songs = []; S.active = null; S.playhead = 0; S.dirty = false;
    hist.undo.length = 0; hist.redo.length = 0; updUndo();
    busyText("Reading the waveform", src.title || "");
    busyProgress(0);
    S.prep = await TS.prepare(buf, busyProgress);
    const L = TS.loudness(S.prep);
    S.view = { t0: 0, t1: buf.duration };
    S.sel = { a: L.contentStart, b: L.contentEnd };
    const tags = guessTags(src);
    $("tagArtist").value = tags.artist; $("tagAlbum").value = tags.album; $("tagYear").value = tags.year;
    $("welcome").hidden = true;
    document.title = (src.title || "Untitled") + " — Trim Bench";
    renderSource();
    $("btnChapters").disabled = !(src.chapters && src.chapters.length >= 2);
    $("btnChapters").title = $("btnChapters").disabled ? "This source has no chapter marks" : `Use the ${src.chapters.length} chapter marks from the video`;
    $("optCount").value = "";
    ovDirty = true; staticDirty = true;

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
  }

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
  async function fetchUrl(raw) {
    let url = String(raw || "").trim();
    if (!url) { $("urlInput").focus(); return; }
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    if (!helper.on) { showYtDialog("standalone"); return; }
    if (!helper.status) await refreshHelper();
    if (!helper.status || !helper.status.ytdlp) {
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
      const ab = await res.arrayBuffer();
      busyText("Decoding audio", r.title || "");
      const buf = await decode(ab);
      await adopt(buf, {
        kind: "youtube", name: r.title, title: r.title, uploader: r.uploader, artist: r.artist, album: r.album,
        year: r.release_year || "", url: r.webpage_url, media: r.media, chapters: r.chapters || [], description: r.description || "",
      });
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
      $("ytTitle").textContent = "YouTube links need the Trim Bench app";
      $("ytBody").innerHTML = "This page was opened directly, so it can't download anything. Start Trim Bench by double-clicking <b>Trim Bench.pyw</b> in the trim-bench folder — it opens this same editor with YouTube downloads and saving straight into a folder switched on.";
      $("ytInstall").hidden = true;
    } else {
      $("ytTitle").textContent = "Set up YouTube downloads";
      $("ytBody").innerHTML = "Trim Bench uses <b>yt-dlp</b>, a free open-source downloader, to get the audio from YouTube links. It's a single file (about 25&nbsp;MB) from the official yt-dlp releases on GitHub, saved in Trim Bench's <code>tools</code> folder.";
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
      status("YouTube downloads are ready (yt-dlp " + (fin.result && fin.result.version || "") + ")");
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
  function setMode(m, quiet) {
    S.mode = m;
    const app = $("app");
    app.classList.toggle("mode-split", m === "split");
    app.classList.toggle("mode-trim", m === "trim");
    $("modeSplit").classList.toggle("on", m === "split");
    $("modeTrim").classList.toggle("on", m === "trim");
    $("modeSplit").setAttribute("aria-selected", m === "split");
    $("modeTrim").setAttribute("aria-selected", m === "trim");
    $("btnSetIn").title = m === "split" ? "Move the start of the song under the playhead here ( [ )" : "Start the selection at the playhead ( [ )";
    $("btnSetOut").title = m === "split" ? "Move the end of the song under the playhead here ( ] )" : "End the selection at the playhead ( ] )";
    $("tagAlbumLbl").textContent = m === "split" ? "Album" : "Title";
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
    tidy();
    renderTable();
    syncReadouts();
    staticDirty = true;
    requestDraw();
  }

  function outLength() {
    if (!S.buf) return 0;
    if (S.mode === "split") return S.songs.filter((s) => s.on).reduce((a, s) => a + (s.end - s.start), 0);
    const len = S.sel.b - S.sel.a;
    return S.trimMode === "keep" ? len : dur() - len;
  }

  function syncReadouts() {
    const has = !!S.buf;
    $("mOut").textContent = has ? fmtShort(outLength()) : "—";
    $("lcdTotal").textContent = "/ " + fmtShort(dur());
    updateLcd();
    // trim panel
    $("tIn").value = fmt(S.sel.a);
    $("tOut").value = fmt(S.sel.b);
    $("selLen").textContent = fmt(S.sel.b - S.sel.a);
    $("trimKeep").classList.toggle("on", S.trimMode === "keep");
    $("trimDel").classList.toggle("on", S.trimMode === "delete");
    $("trimHint").innerHTML = S.trimMode === "keep"
      ? `Everything outside the selection is dropped. Result: <b>${fmt(outLength(), 1)}</b>`
      : `The selection is cut out and the two sides are joined. Result: <b>${fmt(outLength(), 1)}</b>`;
    const n = S.songs.filter((s) => s.on).length;
    $("songCount").textContent = S.songs.length ? (n === S.songs.length ? n : `${n} of ${S.songs.length}`) : "";
    $("songsEmpty").hidden = S.songs.length > 0 || !has;
    const act = activeSong();
    $("btnMerge").disabled = !act || songIdx(act.id) >= S.songs.length - 1;
    $("btnRemove").disabled = !act;
    for (const id of ["btnFind", "btnTracklist", "btnPlay", "btnStop", "btnHome", "btnSetIn", "btnSetOut", "btnSplitHere",
      "btnZoomIn", "btnZoomOut", "btnZoomFit", "btnZoomSel", "btnPlaySel", "btnPlayResult", "btnSelAll"]) $(id).disabled = !has;
    $("btnZoomSel").disabled = !has || (S.mode === "split" ? !act : S.sel.b - S.sel.a < 0.05);
    syncExport();
  }

  function syncExport() {
    if (S.exporting) return;
    const has = !!S.buf;
    const n = S.mode === "split" ? S.songs.filter((s) => s.on).length : 1;
    const fmtV = $("optFormat").value, isMp3 = fmtV !== "wav";
    $("exportLabel").textContent = S.mode === "split" ? (n === 1 ? "Export 1 song" : `Export ${n} songs`) : "Export trim";
    $("btnExport").disabled = !has || outLength() < 0.05 || (S.mode === "split" && n === 0);
    const folder = exportFolder();
    if (helper.on && helper.status) {
      $("destPath").textContent = helper.status.output_dir + (S.mode === "split" && folder ? "\\" + folder : "");
      $("destPath").title = $("destPath").textContent;
      $("destChange").hidden = false;
    } else {
      $("destPath").textContent = S.mode === "split" && n > 1 ? "Downloads, as one .zip" : "Downloads";
      $("destChange").hidden = true;
    }
    if (isMp3 && !window.lamejs && !lameLoading && !lameFailed) loadLame();
  }
  function exportFolder() {
    return safeName($("tagAlbum").value || (S.src && S.src.title) || "", "Trim Bench export");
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
  }

  function setStartHere() {
    if (!S.buf) return;
    const t = S.playhead;
    if (S.mode === "trim") { record(); setSel(t, Math.max(t + 0.01, S.sel.b)); status("Selection starts at " + fmt(t)); return; }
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
    if (S.mode === "trim") { record(); setSel(Math.min(S.sel.a, t - 0.01), t); status("Selection ends at " + fmt(t)); return; }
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
      s.end = t;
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
  function mergeNext() {
    const s = activeSong();
    if (!s) return;
    const i = songIdx(s.id), nx = S.songs[i + 1];
    if (!nx) return;
    record();
    s.end = nx.end;
    S.songs.splice(i + 1, 1);
    changed();
    status(`Merged into ${s.title}`);
  }
  function removeSong() {
    const s = activeSong();
    if (!s) return;
    const i = songIdx(s.id);
    record();
    S.songs.splice(i, 1);
    S.active = S.songs.length ? S.songs[Math.min(i, S.songs.length - 1)].id : null;
    changed();
    status(`Removed ${s.title} — its audio won't be exported. Ctrl+Z brings it back.`);
  }
  function setSel(a, b) {
    const d = dur();
    a = clamp(a, 0, d); b = clamp(b, 0, d);
    S.sel = { a: Math.min(a, b), b: Math.max(a, b) };
    changed();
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
      if (!s.on) tr.classList.add("off");
      const color = palette()[i % 8];
      tr.innerHTML =
        `<td class="c-inc"><input type="checkbox" ${s.on ? "checked" : ""} title="Export this song"></td>` +
        `<td class="c-n"><span class="sw" style="background:${color}"></span>${pad2(i + 1)}</td>` +
        `<td class="c-title"><input class="tx" spellcheck="false"></td>` +
        `<td class="c-t"><input class="tm st" spellcheck="false"></td>` +
        `<td class="c-t"><input class="tm en" spellcheck="false"></td>` +
        `<td class="c-len"></td>` +
        `<td class="c-act"><span class="state"></span>` +
        `<button class="mini" data-act="in" title="Hear the first ${HEAR} seconds"><svg><use href="#i-hear-in"/></svg></button>` +
        `<button class="mini" data-act="out" title="Hear the last ${HEAR} seconds"><svg><use href="#i-hear-out"/></svg></button>` +
        `<button class="mini" data-act="play" title="Play this song (Enter)"><svg><use href="#i-play"/></svg></button></td>`;
      const tx = tr.querySelector(".tx");
      tx.value = s.title;
      tx.placeholder = "Track " + pad2(i + 1);
      tr.querySelector(".st").value = fmt(s.start);
      tr.querySelector(".en").value = fmt(s.end);
      tr.querySelector(".c-len").textContent = fmtShort(s.end - s.start);
      tb.appendChild(tr);
      rowById.set(s.id, tr);
    });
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
    tr.querySelector(".c-len").textContent = fmtShort(s.end - s.start);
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
      selectSong(s.id);
      if (btn.dataset.act === "play") playSong(s);
      else if (btn.dataset.act === "in") playRanges([{ a: s.start, b: Math.min(s.end, s.start + HEAR) }]);
      else if (btn.dataset.act === "out") playRanges([{ a: Math.max(s.start, s.end - HEAR), b: s.end }]);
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

  /* ============================================================ playback */
  const P = { nodes: [], plan: null, t0: 0, total: 0, raf: 0 };
  function playRanges(ranges) {
    if (!S.buf) return;
    stopPlay();
    const ac = audioCtx(), t0 = ac.currentTime + 0.04;
    let acc = 0;
    const plan = [];
    for (const r of ranges) {
      const len = r.b - r.a;
      if (len < 0.01) continue;
      const n = ac.createBufferSource();
      n.buffer = S.buf;
      n.connect(ac.destination);
      n.start(t0 + acc, r.a, len);
      P.nodes.push(n);
      plan.push({ at: acc, len, a: r.a });
      acc += len;
    }
    if (!plan.length) return;
    P.plan = plan; P.t0 = t0; P.total = acc;
    setPlayIcon(true);
    tickPlay();
  }
  function tickPlay() {
    if (!P.plan) return;
    const e = audioCtx().currentTime - P.t0;
    if (e >= P.total) {
      const last = P.plan[P.plan.length - 1];
      S.playhead = last.a + last.len;
      stopPlay();
      return;
    }
    const el = Math.max(0, e);
    for (const p of P.plan) if (el >= p.at && el < p.at + p.len) { S.playhead = p.a + (el - p.at); break; }
    follow();
    updateLcd();
    requestDraw();
    P.raf = requestAnimationFrame(tickPlay);
  }
  function stopPlay() {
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
    if (!S.buf) return;
    if (P.plan) { stopPlay(); return; }
    let from = S.playhead;
    if (from >= dur() - 0.05) from = 0;
    playRanges([{ a: from, b: dur() }]);
  }
  function playSong(s) { selectSong(s.id); playRanges([{ a: s.start, b: s.end }]); }
  function seek(t) {
    S.playhead = clamp(t, 0, dur());
    if (P.plan) playRanges([{ a: S.playhead, b: dur() }]);
    updateLcd();
    requestDraw();
  }
  function setPlayIcon(on) {
    $("btnPlay").querySelector("use").setAttribute("href", on ? "#i-pause" : "#i-play");
    $("btnPlay").title = on ? "Pause (Space)" : "Play from the playhead (Space)";
  }
  function updateLcd() { $("lcdTime").textContent = fmt(S.playhead); }
  function resultRanges() {
    if (S.trimMode === "keep") return [{ a: S.sel.a, b: S.sel.b }];
    return [{ a: 0, b: S.sel.a }, { a: S.sel.b, b: dur() }];
  }
  function follow() {
    const { t0, t1 } = S.view, span = t1 - t0;
    if (drag) return;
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
    staticDirty = ovDirty = true;
    requestDraw();
  }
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

  function columns(t0, t1, cols) {
    const Pp = S.prep, sr = Pp.sr, n = Pp.n, chs = S.chans, nch = chs.length;
    const mn = new Float32Array(cols), mx = new Float32Array(cols), rm = new Float32Array(cols), has = new Uint8Array(cols);
    const spp = ((t1 - t0) * sr) / cols;
    let lv = null;
    for (const L of Pp.levels) if (L.bs <= spp) lv = L;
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
      for (let x = 0; x < cols; x++) {
        const t = t0 + (x + 0.5) * step, inside = t >= S.sel.a && t < S.sel.b;
        out[x] = (S.trimMode === "keep") === inside ? C.wave : C.off;
      }
      return out;
    }
    let k = 0;
    for (let x = 0; x < cols; x++) {
      const t = t0 + (x + 0.5) * step;
      while (k < S.songs.length && S.songs[k].end <= t) k++;
      const s = S.songs[k];
      out[x] = s && t >= s.start && s.on ? C.pal[k % 8] : C.off;
    }
    return out;
  }

  function renderStatic() {
    const ctx = sg;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = C.well;
    ctx.fillRect(0, 0, W, H);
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
      S.songs.forEach((s, i) => {
        const xa = tToX(s.start), xb = tToX(s.end);
        if (xb < 0 || xa > W) return;
        const col = C.pal[i % 8], act = s.id === S.active;
        ctx.fillStyle = rgba(col, act ? 0.14 : 0.06);
        ctx.fillRect(xa, top, xb - xa, bh);
        if (!s.on) { ctx.fillStyle = hatch(ctx); ctx.fillRect(xa, top, xb - xa, bh); }
      });
    } else {
      const xa = tToX(S.sel.a), xb = tToX(S.sel.b);
      if (S.trimMode === "keep") { ctx.fillStyle = C.selSoft; ctx.fillRect(xa, top, xb - xa, bh); }
      else { ctx.fillStyle = hatch(ctx); ctx.fillRect(xa, top, xb - xa, bh); }
    }

    // centre line
    ctx.fillStyle = C.lineSoft;
    ctx.fillRect(0, Math.round(mid), W, 1);

    // waveform: peak envelope (soft) + RMS body (solid)
    const d = columns(t0, t1, W), cols = columnColors(t0, t1, W);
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
      });
      if (hoverEdge) {
        ctx.fillStyle = C.sel;
        ctx.fillRect(Math.round(tToX(hoverEdge.t)) - 1, 0, 3, H - RULER);
      }
    } else {
      const xa = tToX(S.sel.a), xb = tToX(S.sel.b);
      const tag = (S.trimMode === "keep" ? "KEEP " : "CUT ") + fmt(S.sel.b - S.sel.a, 1);
      ctx.fillStyle = rgba(C.sel.startsWith("#") ? C.sel : "#e3b660", 0.35);
      ctx.fillRect(xa, 3, Math.max(1, xb - xa), LANE - 6);
      if (xb - xa > 60) { ctx.fillStyle = C.ink; ctx.fillText(tag, Math.max(0, xa) + 6, LANE / 2 + 0.5); }
      for (const x of [xa, xb]) {
        ctx.fillStyle = C.sel;
        ctx.fillRect(Math.round(x) - 1, 0, hoverEdge && Math.abs(tToX(hoverEdge.t) - x) < 1 ? 3 : 2, H - RULER);
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(x - 5, mid - 14, 10, 28, 3) : ctx.rect(x - 5, mid - 14, 10, 28);
        ctx.fill();
      }
    }

    // ruler
    ctx.fillStyle = C.chrome;
    ctx.fillRect(0, H - RULER, W, RULER);
    ctx.fillStyle = C.line;
    ctx.fillRect(0, H - RULER, W, 1);
    const span = t1 - t0;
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

  function compose() {
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.clearRect(0, 0, W, H);
    g.drawImage(stat, 0, 0, W, H);
    if (!S.buf) return;
    if (S.hoverT != null && !drag) {
      const x = Math.round(tToX(S.hoverT)) + 0.5;
      g.strokeStyle = C.faint; g.lineWidth = 1; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(x, LANE); g.lineTo(x, H - RULER); g.stroke();
      g.setLineDash([]);
    }
    const px = tToX(S.playhead);
    if (px >= -2 && px <= W + 2) {
      g.fillStyle = C.ink;
      g.fillRect(Math.round(px), 0, 1, H - RULER);
      g.beginPath(); g.moveTo(px - 5, 0); g.lineTo(px + 5, 0); g.lineTo(px, 7); g.closePath(); g.fill();
    }
  }

  function drawOverview() {
    og.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (!S.buf || !S.prep) { og.fillStyle = C.well; og.fillRect(0, 0, OW, OH); return; }
    const d = dur();
    if (ovDirty) {
      oc.setTransform(DPR, 0, 0, DPR, 0, 0);
      oc.fillStyle = C.well;
      oc.fillRect(0, 0, OW, OH);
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
      S.songs.forEach((s, i) => {
        og.fillStyle = rgba(C.pal[i % 8], s.on ? 0.85 : 0.3);
        og.fillRect(x(s.start), OH - 5, Math.max(1, x(s.end) - x(s.start) - 1), 4);
        og.fillStyle = rgba(C.pal[i % 8], s.id === S.active ? 0.2 : 0.07);
        og.fillRect(x(s.start), 0, Math.max(1, x(s.end) - x(s.start) - 1), OH - 5);
      });
    } else {
      og.fillStyle = rgba(C.sel.startsWith("#") ? C.sel : "#e3b660", 0.8);
      og.fillRect(x(S.sel.a), OH - 5, Math.max(1, x(S.sel.b) - x(S.sel.a)), 4);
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
    if (S.mode === "trim") return [{ t: S.sel.a, trim: "a" }, { t: S.sel.b, trim: "b" }];
    S.songs.forEach((s, i) => {
      const prev = S.songs[i - 1], last = out[out.length - 1];
      if (prev && last && last.left === prev && Math.abs(prev.end - s.start) < 1e-6) last.right = s;
      else out.push({ t: s.start, left: null, right: s });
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
      if (e.trim === "a") S.sel.a = clamp(t, 0, S.sel.b - 0.01);
      else S.sel.b = clamp(t, S.sel.a + 0.01, d);
      e.t = e.trim === "a" ? S.sel.a : S.sel.b;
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

  wave.addEventListener("pointerdown", (e) => {
    if (!S.buf || e.button !== 0 || !$("busy").hidden) return;
    wave.setPointerCapture(e.pointerId);
    const x = localX(e), t = xToT(x), edge = hitEdge(x);
    if (edge) { drag = { kind: "edge", edge, before: snapshot(), moved: false }; return; }
    if (S.mode === "trim") { drag = { kind: "select", anchor: t, x0: x, before: snapshot(), moved: false }; return; }
    if (e.shiftKey) { drag = { kind: "create", anchor: t, x0: x, before: snapshot(), song: null }; return; }
    drag = { kind: "pan", x0: x, v0: { ...S.view }, moved: false };
    wave.style.cursor = "grabbing";
  });
  wave.addEventListener("pointermove", (e) => {
    if (!S.buf) return;
    const x = localX(e), t = xToT(x);
    S.hoverT = t;
    $("hoverTime").textContent = fmt(t);
    if (!drag) {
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
      if (drag.edge.trim) syncReadouts();
      hoverEdge = drag.edge;
      staticDirty = true;
    } else if (drag.kind === "select") {
      if (Math.abs(x - drag.x0) > 3) drag.moved = true;
      if (drag.moved) { const a = Math.min(drag.anchor, t), b = Math.max(drag.anchor, t); S.sel = { a, b }; syncReadouts(); staticDirty = true; }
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
    if (!drag) return;
    const d = drag;
    drag = null;
    const x = localX(e), t = xToT(x);
    if (d.kind === "edge") {
      if (d.moved) { record(d.before); changed(); }
    } else if (d.kind === "select") {
      if (d.moved && S.sel.b - S.sel.a > 0.01) { record(d.before); changed(); }
      else { S.sel = JSON.parse(d.before).sel; seek(t); }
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
  wave.addEventListener("pointerleave", () => { if (!drag) { S.hoverT = null; $("hoverTime").textContent = ""; if (hoverEdge) { hoverEdge = null; staticDirty = true; } requestDraw(); } });
  wave.addEventListener("dblclick", (e) => {
    if (!S.buf) return;
    const t = xToT(localX(e));
    if (S.mode === "split") { const s = songAt(t); if (s) { selectSong(s.id); zoomTo(s.start, s.end); } }
  });
  wave.addEventListener("wheel", (e) => {
    if (!S.buf) return;
    e.preventDefault();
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
    if (!S.buf) return;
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
    if (!S.buf) return;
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
      S.feat = await TS.analyze(S.buf, S.prep, busyProgress, () => BUSY.cancelled);
      const r = TS.detect(S.prep, S.feat, { count: count > 0 ? count : null, minLen: +$("optMin").value, sensitivity: +$("optSens").value });
      if (!opt.initial) record();
      S.songs = r.songs.map((s) => newSong(s.start, s.end));
      S.active = S.songs.length ? S.songs[0].id : null;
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

  /* ============================================================== export */
  let lameLoading = false, lameFailed = false, lameSrc = "";
  function loadLame() {
    lameLoading = true;
    const tryLoad = (src, next) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => { lameLoading = false; lameSrc = new URL(src, location.href).href; syncExport(); };
      s.onerror = () => { s.remove(); if (next) next(); else { lameLoading = false; lameFailed = true; } };
      document.head.appendChild(s);
    };
    tryLoad("vendor/lame.min.js", () => tryLoad("https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js"));
  }

  function sliceAudio(ranges, fade) {
    const sr = S.buf.sampleRate, nch = S.chans.length;
    const segs = ranges.map((r) => ({ a: Math.round(r.a * sr), b: Math.round(r.b * sr) })).filter((r) => r.b > r.a);
    const total = segs.reduce((acc, r) => acc + r.b - r.a, 0);
    const channels = [];
    const seams = [];
    for (let c = 0; c < nch; c++) {
      const out = new Float32Array(total);
      let o = 0;
      segs.forEach((r, i) => { out.set(S.chans[c].subarray(r.a, r.b), o); o += r.b - r.a; if (c === 0 && i < segs.length - 1) seams.push(o); });
      channels.push(out);
    }
    if (fade > 0 && total > 8) {
      const F = Math.max(2, Math.min(Math.round(fade * sr), Math.floor(total / 3)));
      const curve = new Float32Array(F);
      for (let k = 0; k < F; k++) curve[k] = 0.5 - 0.5 * Math.cos((Math.PI * k) / F);
      const T = Math.max(2, Math.min(Math.round(0.005 * sr), Math.floor(total / 8)));
      for (const ch of channels) {
        for (let k = 0; k < F; k++) { ch[k] *= curve[k]; ch[total - 1 - k] *= curve[k]; }
        for (const m of seams) for (let k = 0; k < T; k++) { const gk = k / T; if (m - 1 - k >= 0) ch[m - 1 - k] *= gk; if (m + k < total) ch[m + k] *= gk; }
      }
    }
    return { sampleRate: sr, length: total, channels };
  }

  function exportPlan() {
    const artist = $("tagArtist").value.trim(), album = $("tagAlbum").value.trim(), year = $("tagYear").value.trim();
    const fade = parseFloat($("optFade").value) || 0;
    if (S.mode === "trim") {
      const base = safeName(album || (S.src && S.src.title) || "audio", "audio");
      return [{ id: null, name: base + " (trim)", ranges: resultRanges(), fade, tags: { title: album || (S.src && S.src.title) || "", artist, album, year } }];
    }
    const on = S.songs.filter((s) => s.on);
    return on.map((s, i) => ({
      id: s.id, name: `${pad2(i + 1)} - ${safeName(s.title, "Track " + pad2(i + 1))}`, ranges: [{ a: s.start, b: s.end }], fade,
      tags: { title: s.title, artist, album, year, track: i + 1, total: on.length },
    }));
  }

  async function runExport() {
    if (!S.buf || S.exporting) return;
    const plan = exportPlan();
    if (!plan.length) return;
    const fv = $("optFormat").value, isMp3 = fv !== "wav", kbps = isMp3 ? parseInt(fv.split("-")[1], 10) : 0, ext = isMp3 ? "mp3" : "wav";
    if (isMp3 && !window.lamejs) { note("The MP3 encoder isn't loaded (no internet?). Choose WAV, or try again in a moment.", "warn"); lameFailed = false; loadLame(); return; }
    stopPlay();
    S.exporting = true;
    let cancelled = false;
    const btn = $("btnExport");
    btn.disabled = false;
    $("exportLabel").textContent = "Cancel export";
    btn.onclick = () => { cancelled = true; $("exportLabel").textContent = "Cancelling…"; for (const w of workers) w.terminate(); };
    note("");
    const folder = exportFolder(), files = [], workers = [];
    const prog = new Map();
    let done = 0;
    const showProg = () => {
      let p = done;
      for (const v of prog.values()) p += v;
      sprog(p / plan.length);
      status(plan.length > 1 ? `Exporting… ${done} of ${plan.length} songs done` : "Exporting…");
    };
    try {
      // several songs encode at once in background workers (falls back to one at a time)
      let lanes = 1;
      if (isMp3 && plan.length > 1 && lameSrc) {
        const want = clamp((navigator.hardwareConcurrency || 2) - 1, 1, 4);
        for (let i = 0; i < Math.min(want, plan.length); i++) {
          const w = await TE.mp3Worker(lameSrc);
          if (!w) break;
          workers.push(w);
        }
        lanes = Math.max(1, workers.length);
      }
      const queue = plan.slice();
      const handle = async (it, worker) => {
        const fname = it.name + "." + ext;
        if (it.id != null) rowState(it.id, "…");
        prog.set(it, 0);
        showProg();
        await sleep(0);
        const seg = sliceAudio(it.ranges, it.fade);
        const onP = (p) => { prog.set(it, p); showProg(); if (it.id != null) rowState(it.id, Math.round(p * 100) + "%"); };
        const blob = !isMp3 ? TE.wav(seg, it.tags)
          : worker ? await worker.encode(seg, kbps, it.tags, onP)
            : await TE.mp3(seg, kbps, it.tags, onP, () => cancelled);
        if (cancelled) throw new Error("cancelled");
        if (helper.on) {
          const q = `?folder=${encodeURIComponent(S.mode === "split" ? folder : "")}&name=${encodeURIComponent(fname)}`;
          await api("/api/save" + q, { body: blob });
          lastFolder = S.mode === "split" ? folder : "";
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
          try { await handle(queue.shift(), workers[k]); }
          catch (e) { cancelled = true; throw e; }
        }
      }));
      if (cancelled) throw new Error("cancelled");
      if (!helper.on) {
        files.sort((a, b) => a.order - b.order);
        if (files.length === 1) download(files[0].blob, files[0].name);
        else {
          status("Packing the zip…");
          const entries = [];
          for (const f of files) entries.push({ name: folder + "/" + f.name, data: new Uint8Array(await f.blob.arrayBuffer()) });
          download(TE.zip(entries), folder + ".zip");
        }
      }
      S.dirty = false;
      const where = helper.on ? (S.mode === "split" ? helper.status.output_dir + "\\" + folder : helper.status.output_dir) : "your Downloads folder";
      const what = plan.length === 1 ? "1 file" : `${plan.length} songs`;
      status(`Exported ${what} to ${where}`);
      note(`Saved ${what} to ${where}.`, "ok");
      $("btnOpenFolder").hidden = !helper.on;
    } catch (e) {
      if (e.message === "cancelled") { status("Export cancelled"); note("Export cancelled. Files already saved were kept."); }
      else { status("Export failed: " + e.message, "warn"); note("Export failed: " + e.message, "warn"); }
    } finally {
      for (const w of workers) w.terminate();
      S.exporting = false;
      sprog(null);
      btn.onclick = runExport;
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
  $("btnOpen").onclick = $("wOpen").onclick = () => $("fileInput").click();
  $("fileInput").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; openFile(f); };
  $("wDemo").onclick = loadDemo;
  $("urlForm").onsubmit = (e) => { e.preventDefault(); fetchUrl($("urlInput").value); };
  $("modeSplit").onclick = () => { setMode("split"); if (S.buf && !S.songs.length) status("Use Find songs to detect the songs, or paste a track list."); };
  $("modeTrim").onclick = () => setMode("trim");
  $("trimKeep").onclick = () => setTrimMode("keep");
  $("trimDel").onclick = () => setTrimMode("delete");
  $("btnUndo").onclick = undo;
  $("btnRedo").onclick = redo;
  $("btnPlay").onclick = togglePlay;
  $("btnStop").onclick = () => { stopPlay(); };
  $("btnHome").onclick = () => { seek(0); setView(0, S.view.t1 - S.view.t0); };
  $("btnSetIn").onclick = setStartHere;
  $("btnSetOut").onclick = setEndHere;
  $("btnSplitHere").onclick = splitHere;
  $("btnMerge").onclick = mergeNext;
  $("btnRemove").onclick = removeSong;
  $("btnZoomIn").onclick = () => zoomBy(0.5);
  $("btnZoomOut").onclick = () => zoomBy(2);
  $("btnZoomFit").onclick = () => setView(0, dur());
  $("btnZoomSel").onclick = () => { const s = activeSong(); if (S.mode === "split" && s) zoomTo(s.start, s.end); else if (S.mode === "trim") zoomTo(S.sel.a, S.sel.b); };
  $("btnFind").onclick = () => findSongs();
  $("btnPlaySel").onclick = () => playRanges([{ a: S.sel.a, b: S.sel.b }]);
  $("btnPlayResult").onclick = () => playRanges(resultRanges());
  $("btnSelAll").onclick = () => { record(); setSel(0, dur()); };
  $("btnExport").onclick = runExport;
  $("btnOpenFolder").onclick = () => openFolder();
  $("destChange").onclick = chooseFolder;
  for (const id of ["tIn", "tOut"]) {
    $(id).addEventListener("change", () => {
      const v = parseTime($(id).value);
      if (v == null || !S.buf) { syncReadouts(); return; }
      record();
      if (id === "tIn") setSel(v, S.sel.b); else setSel(S.sel.a, v);
    });
    $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });
  }
  for (const id of ["tagArtist", "tagAlbum", "tagYear"]) $(id).addEventListener("input", syncExport);
  $("optFormat").onchange = () => { PREFS.format = $("optFormat").value; savePrefs(); syncExport(); };
  $("optFade").onchange = () => { PREFS.fade = $("optFade").value; savePrefs(); };
  $("optMin").onchange = () => { PREFS.minLen = $("optMin").value; savePrefs(); };
  $("optSens").oninput = () => { PREFS.sens = +$("optSens").value; savePrefs(); };
  $("optSnap").onchange = () => { PREFS.snap = $("optSnap").checked; savePrefs(); };
  $("optCount").addEventListener("input", () => { $("sensWrap").style.opacity = $("optCount").value ? 0.4 : 1; });
  $("optCount").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); findSongs(); } });

  // menu
  const menu = $("menu");
  function closeMenu() { menu.hidden = true; $("btnMenu").setAttribute("aria-expanded", "false"); }
  $("btnMenu").onclick = (e) => {
    e.stopPropagation();
    if (!menu.hidden) { closeMenu(); return; }
    for (const b of menu.querySelectorAll("[data-needs]")) {
      const needs = b.dataset.needs.split(" ");
      b.disabled = (needs.includes("helper") && !helper.on) || (needs.includes("source-yt") && !(S.src && S.src.media));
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
    if (cmd === "open") $("fileInput").click();
    else if (cmd === "demo") loadDemo();
    else if (cmd === "keep-source") keepSource();
    else if (cmd === "open-folder") openFolder("");
    else if (cmd === "choose-folder") chooseFolder();
    else if (cmd === "update-ytdlp") updateYtdlp();
    else if (cmd === "theme") cycleTheme();
    else if (cmd === "keys") $("dlgKeys").showModal();
    else if (cmd === "about") $("dlgAbout").showModal();
  });

  // theme
  const THEMES = ["dark", "light", "system"], THEME_NAMES = { dark: "Dark", light: "Light", system: "Match Windows" };
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    $("themeName").textContent = THEME_NAMES[t];
    readColors();
    staticDirty = ovDirty = true;
    if (S.buf) renderTable();
    requestDraw();
  }
  function cycleTheme() {
    PREFS.theme = THEMES[(THEMES.indexOf(PREFS.theme) + 1) % THEMES.length];
    savePrefs();
    applyTheme(PREFS.theme);
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (PREFS.theme === "system") applyTheme("system"); });

  // splitter
  const splitter = $("splitter");
  function setPanelH(h) {
    h = clamp(h, 170, Math.max(170, window.innerHeight - 300));
    document.documentElement.style.setProperty("--panel-h", h + "px");
    return h;
  }
  splitter.addEventListener("pointerdown", (e) => {
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add("drag");
    const y0 = e.clientY, h0 = $("panels").getBoundingClientRect().height;
    const mv = (ev) => { PREFS.panelH = setPanelH(h0 - (ev.clientY - y0)); };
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
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) openFile(f);
    else {
      const txt = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
      if (txt && /^https?:\/\//.test(txt.trim())) fetchUrl(txt.trim());
    }
  });

  // keyboard
  document.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    const tag = (e.target.tagName || "").toLowerCase();
    const typing = tag === "input" && !["checkbox", "radio", "range"].includes(e.target.type) || tag === "textarea" || tag === "select";
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === "o") { e.preventDefault(); $("fileInput").click(); return; }
    if (ctrl && e.key.toLowerCase() === "e") { e.preventDefault(); runExport(); return; }
    if (typing) { if (e.key === "Escape") e.target.blur(); return; }
    if (ctrl && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (ctrl && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    if (ctrl && e.key.toLowerCase() === "l") { e.preventDefault(); $("urlInput").focus(); return; }
    if (ctrl || e.altKey) return;
    if (e.key === "?") { $("dlgKeys").showModal(); return; }
    if (!S.buf) return;
    const step = e.shiftKey ? 10 : 1;
    switch (e.key) {
      case " ": e.preventDefault(); togglePlay(); break;
      case "Escape": stopPlay(); break;
      case "Enter": { const s = activeSong(); if (S.mode === "split" && s) { e.preventDefault(); playSong(s); } else if (S.mode === "trim") playRanges(resultRanges()); break; }
      case "Home": e.preventDefault(); seek(0); reveal(0, 0.01); break;
      case "End": e.preventDefault(); seek(dur()); reveal(dur() - 0.01, dur()); break;
      case "ArrowLeft": e.preventDefault(); seek(S.playhead - step); reveal(S.playhead, S.playhead); break;
      case "ArrowRight": e.preventDefault(); seek(S.playhead + step); reveal(S.playhead, S.playhead); break;
      case "ArrowUp": case "ArrowDown": {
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
      case "m": case "M": mergeNext(); break;
      case "Delete": if (S.mode === "split") { e.preventDefault(); removeSong(); } break;
      case "+": case "=": zoomBy(0.5); break;
      case "-": case "_": zoomBy(2); break;
      case "f": case "F": case "0": setView(0, dur()); break;
      case "z": case "Z": $("btnZoomSel").click(); break;
      default: break;
    }
  });

  window.addEventListener("beforeunload", (e) => {
    if (S.dirty && S.buf) { e.preventDefault(); e.returnValue = ""; }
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

  /* ================================================================ init */
  $("optFormat").value = PREFS.format;
  $("optFade").value = PREFS.fade;
  $("optMin").value = PREFS.minLen;
  $("optSens").value = PREFS.sens;
  $("optSnap").checked = PREFS.snap !== false;
  setPanelH(PREFS.panelH || 300);
  applyTheme(PREFS.theme);
  setMode("split", true);
  changed();
  new ResizeObserver(resize).observe($("wave"));
  resize();
  refreshHelper();
  if (!window.lamejs) loadLame();
  status(helper.on ? "Ready — open a file or paste a YouTube link." : "Ready — open a file to start. (YouTube links need Trim Bench.pyw.)");
})();
