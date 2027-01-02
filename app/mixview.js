/* Trim Bench — the Edit & mix tab: songs and pieces of songs on tracks. This file is what you see and touch: drawing,
   mouse and keys, the track heads, the list of songs, taking recordings in, and keeping each mix in History.
   What can be done with the pieces is in mix.js. app.js hands over its own helpers in `A` and passes on everything that
   happens while the tab is open. */
(function (root) {
  "use strict";
  root.TBMixView = function (A) {
    const M = root.TBMix, D = root.TBDsp, TS = root.TBSplit, TD = root.TBDemo, H = root.TBHistory;
    const { $, S, P, clamp, fmt, fmtShort, plural, status, rgba, RULER } = A;
    const SR = M.SR, wave = $("wave"), svg = (id) => `<svg><use href="#i-${id}"/></svg>`;
    const PIECEWISE = 10 * 60;  // WebM/Opus recordings longer than this are read a piece at a time
    const ROOM = 75 * 60;       // seconds of other audio a mix can hold at once
    const WHOLE = 15 * 60;      // up to this length the beat is looked for in the whole recording
    const HEAD = 15;            // the strip with a piece's name

    /* ============================================================== state */
    // The mix (see mix.js) also holds the list of songs to place:
    //   mix.bin: [{ id, rec, a, b, name, col, fx?, parts? }]   parts: the stretches it's made of, when it's more than one
    // and every piece has `item`, the song it came from. All of that is saved, and it's what undo goes back to.
    const blank = () => ({ ...M.create(), bin: [] });
    const X = {
      mix: blank(),
      recs: new Map(),  // the recordings themselves: { id, dur, n, sr, nch, chans, long, prep, loud, noises, heard, beats, … }
      videos: new Map(),
      sel: new Set(),   // ids of the selected pieces
      track: null,      // the track last clicked: where things get pasted
      mark: null,       // a marked stretch of one track: { track, t0, t1 }
      board: null,      // what was copied
      guide: null,      // where to draw the line something is snapping to
      scroll: 0, id: null, created: 0, exported: 0, join: null, fromSnapshot: null,
      epoch: 0,         // goes up whenever another mix takes over, so work begun for the last one can tell
      snap: A.PREFS.mixSnap !== false, close: A.PREFS.mixClose !== false,
    };
    const itemOf = (c) => X.mix.bin.find((i) => i.id === c.item) || null;
    const nameOf = (c) => { const i = itemOf(c); return i ? i.name : "Piece"; };
    const ready = (id) => { const r = X.recs.get(id); return !!r && !r.missing; };
    const picked = () => X.mix.clips.filter((c) => X.sel.has(c.id));
    const isOpen = () => X.mix.bin.length > 0;      // there's a mix at all
    const has = () => X.mix.clips.length > 0;       // there's something on the tracks
    const length = () => M.lengthOf(X.mix);
    function outputLength(mix = X.mix) {
      const heard = M.audible(mix);
      return mix.clips.reduce((end, c) => heard.has(c.track) && ready(c.rec) ? Math.max(end, M.endOf(c)) : end, 0);
    }
    // The timeline goes on a bit after the last piece, so things can be moved there. It never ends before the view does,
    // so deleting something doesn't make everything jump.
    const span = () => { const l = length(); return Math.max(60, l + Math.max(20, l * 0.2), S.mode === "mix" ? S.view.t1 : 0); };
    const trackNo = (id) => X.mix.tracks.findIndex((t) => t.id === id);
    const trackName = (id) => { const t = X.mix.tracks.find((x) => x.id === id); return t ? t.name : ""; };
    const beats = (id) => { const r = X.recs.get(id); return r ? r.beats : null; };

    const snapshot = () => JSON.stringify({ mix: X.mix });
    function restore(json) { X.mix = JSON.parse(json).mix; X.mark = null; X.join = null; }
    function refresh() { renderHeads(); renderBin(); A.refresh(); } // something else is selected, or marked
    function rejectConflict(before) {
      const reason = M.conflict(X.mix);
      if (!reason) { M.syncCues(X.mix); return false; }
      X.mix = JSON.parse(before).mix;
      X.sel = new Set([...X.sel].filter((id) => M.get(X.mix,id)));
      refresh();
      queueMicrotask(() => status(reason, "warn"));
      return true;
    }
    function commit(before) { // something was done: remember how it was, and show and play how it is
      if (rejectConflict(before)) return false;
      if (before === snapshot()) { refresh(); return false; }
      A.record(before);
      A.changed();
      A.playAgain();
      return true;
    }
    // do something that can be undone
    function edit(fn) {
      const before = snapshot(), sel = X.sel, mark = X.mark, track = X.track, out = fn();
      if (commit(before)) return out || true;
      X.sel = sel; X.mark = mark; X.track = track; refresh();
      return false;
    }

    /* ======================================================== recordings */
    // Reads of a long recording mostly follow each other, so it's decoded 10 s at a time and the last few are kept.
    function nearby(long) {
      const kept = new Map(), STEP = 10, N = STEP * SR;
      const piece = (k) => {
        const p = kept.get(k) || long.read(k * STEP, (k + 1) * STEP);
        kept.delete(k); kept.set(k, p);
        p.catch(() => kept.delete(k));
        if (kept.size > 8) kept.delete(kept.keys().next().value);
        return p;
      };
      return { async read(t0, t1) {
        const a = Math.round(t0 * SR), n = Math.max(0, Math.round(t1 * SR) - a), out = Array.from({ length: long.numberOfChannels }, () => new Float32Array(n));
        for (let k = Math.floor(a / N); k * N < a + n; k++) {
          const ch = (await piece(k)).channels, s = Math.max(a, k * N), e = Math.min(a + n, k * N + ch[0].length);
          if (e > s) out.forEach((x, c) => x.set(ch[Math.min(c, ch.length - 1)].subarray(s - k * N, e - k * N), s - a));
        }
        return { sampleRate: SR, channels: out };
      } };
    }
    // two channels of a recording, from sample `from`; whatever lies outside it is silence. Mono plays on both sides.
    async function read(rec, from, len) {
      const out = [new Float32Array(len), new Float32Array(len)], s = Math.max(0, from), e = Math.min(rec.n, from + len);
      if (e <= s) return out;
      const ch = rec.long ? (await rec.long.read(s / SR, e / SR)).channels : rec.chans, o = rec.long ? s : 0;
      out.forEach((x, c) => x.set(ch[Math.min(c, ch.length - 1)].subarray(s - o, e - o), s - from));
      return out;
    }
    // Every mix runs at 48 kHz in stereo. Anything else is converted once, when it comes in.
    async function convert(buf) {
      const oc = new OfflineAudioContext(Math.min(2, buf.numberOfChannels), Math.ceil(buf.duration * SR), SR), n = oc.createBufferSource();
      if (buf instanceof AudioBuffer) n.buffer = buf;
      else { n.buffer = oc.createBuffer(buf.chans.length, buf.chans[0].length, buf.sampleRate); buf.chans.forEach((x, c) => n.buffer.copyToChannel(x, c)); }
      n.connect(oc.destination);
      n.start();
      return oc.startRendering();
    }
    const KEYS = ["id", "aid", "size", "kind", "name", "title", "url", "uploader", "fileSize", "dur"];
    const info = (r) => Object.fromEntries(KEYS.map((k) => [k, r[k]]));
    const sameSource = (r, q) => r.kind === q.kind && (r.kind === "youtube" ? r.url === q.url : r.kind === "demo" || (r.name === q.name && (r.fileSize || 0) === (q.fileSize || 0))) && Math.abs(r.dur - q.dur) < 0.05;
    function stub(r) { // a recording whose audio isn't here (yet)
      const rec = { ...r, sr: SR, nch: 2, n: Math.round(r.dur * SR), chans: [], long: null, prep: null, blob: null, missing: true, loud: new Map(), noises: new Map(), heard: [], beats: null };
      rec.live = () => X.recs.get(rec.id) === rec;
      return rec;
    }
    // puts audio into a recording: buf is an AudioBuffer, a long recording (longaudio.js) or { chans, sampleRate, … }
    async function fill(rec, buf, prep) {
      if (!buf.long && (buf.sampleRate !== SR || buf.numberOfChannels > 2)) { A.busyText("Preparing the audio", rec.title); buf = await convert(buf); prep = null; }
      rec.long = buf.long ? nearby(buf) : null;
      rec.nch = buf.numberOfChannels;
      rec.chans = buf.long ? [] : buf.chans || Array.from({ length: rec.nch }, (_, c) => buf.getChannelData(c));
      rec.n = buf.length; rec.dur = buf.duration;
      if (!prep) { A.busyText("Reading the waveform", rec.title); prep = await TS.prepare(buf, A.busyProgress); }
      rec.prep = prep;
      rec.missing = false;
      rec.heard = []; rec.beats = null;
      return rec;
    }
    const heldSecs = () => [...X.recs.values()].reduce((a, r) => a + (r.long || r.missing || r.kind === "demo" ? 0 : r.dur), 0);
    // A recording comes in. One that's already here isn't kept twice. Resolves to { rec, found }: found when it was
    // missing until now. o: { prep, blob, aid, size, lost: the missing one it's meant to be }
    async function takeIn(buf, src, o = {}) {
      const q = { kind: src.kind, name: src.name || "", title: src.title || src.name || "Untitled", url: src.url || "", uploader: src.uploader || "", fileSize: src.fileSize || 0, dur: buf.duration };
      const lost = o.lost && X.recs.get(o.lost);
      if (lost && lost.missing) {
        // a second download can be a hair longer or shorter; a file is the same
        if (Math.abs(lost.dur - q.dur) > (lost.kind === "youtube" ? 1.5 : 0.1)) throw new Error(`That isn't "${lost.title}": it's ${fmt(q.dur, 1)} long instead of ${fmt(lost.dur, 1)}.`);
        await fill(lost, buf, o.prep);
        lost.blob = o.blob || null;
        return { rec: lost, found: true };
      }
      const twin = [...X.recs.values()].find((r) => sameSource(r, q)), used = new Set([...X.mix.bin, ...X.mix.clips].map((i) => i.rec));
      if (twin && !twin.missing) return { rec: twin };
      if (!buf.long && heldSecs() + q.dur > ROOM) {
        // The audio of recordings that were taken out of the mix makes room first. They stay known, for when undo brings
        // their pieces back.
        for (const r of X.recs.values()) if (!used.has(r.id)) Object.assign(r, { missing: true, chans: [], long: null, prep: null, blob: null, heard: [], beats: null });
        if (heldSecs() + q.dur > ROOM) throw new Error(`"${q.title}" doesn't fit: a mix can hold about ${Math.round(ROOM / 60)} minutes of recordings at a time. Cut out the song you need in Split into songs or Trim & combine, export it, and add that file.`);
      }
      const rec = twin || stub({ id: H.newId(), aid: o.aid || null, size: o.size || 0, ...q });
      await fill(rec, buf, o.prep);
      rec.blob = o.blob || null;
      X.recs.set(rec.id, rec);
      return { rec, found: used.has(rec.id) };
    }
    // Keeps the original audio in History, so the mix can be opened again. If it's there already, that one is shared.
    async function keep(rec, fresh = false) {
      if (rec.kind === "demo" || rec.aid || !rec.blob || rec.blob.size > A.AUDIO_MAX) return;
      try {
        for (const p of fresh ? [] : await H.list()) {
          const like = p.kind === "mix" ? (p.recs || []).find((r) => r.aid && sameSource(r, rec)) : p.audio && sameSource({ ...p, dur: p.duration }, rec) ? { aid: p.id, size: p.audio.size } : null;
          if (like && await H.getAudio(like.aid)) { rec.aid = like.aid; rec.size = like.size; return; }
        }
        const aid = H.newId();
        await H.putAudio(aid, rec.blob);
        rec.aid = aid; rec.size = rec.blob.size;
      } catch (e) { rec.aid = null; /* disk full: History keeps the mix without this audio */ }
    }

    /* ------------------------------------------------------------- the beat */
    // Beats are found in the background, one stretch after another: { a, b, res, wait }, all in the recording's time.
    let line = Promise.resolve();
    function hears(rec, a, b) {
      a = Math.max(0, a); b = Math.min(rec.dur, b);
      const had = rec.heard.find((h) => h.a <= a + 0.01 && h.b >= b - 0.01);
      if (had) return had;
      const h = rec.dur <= WHOLE ? { a: 0, b: rec.dur, res: null } : { a: Math.max(0, a - 8), b: Math.min(rec.dur, b + 8), res: null };
      rec.heard.push(h);
      h.wait = line = line.catch(() => {}).then(async () => {
        if (!rec.live()) throw new Error("cancelled");
        const ear = (await A.dsp()).beats(SR), end = Math.round(h.b * SR);
        try {
          for (let o = Math.round(h.a * SR); o < end; o += 10 * SR) {
            if (!rec.live()) throw new Error("cancelled");
            await ear.push(await read(rec, o, Math.min(10 * SR, end - o)));
          }
          const r = await ear.result();
          h.res = { ...r, t0: h.a, beats: r.beats.map((t) => t + h.a) };
        } finally { ear.close(); }
        const done = rec.heard.filter((x) => x.res).sort((p, q) => p.a - q.a), all = [];
        for (const x of done) for (const t of x.res.beats) if (!all.length || t > all[all.length - 1] + 0.15) all.push(t);
        rec.beats = Float64Array.from(all);
        if (rec.live()) { renderBin(); A.redraw(); }
        return h.res;
      });
      h.wait.catch((e) => { rec.heard = rec.heard.filter((x) => x !== h); if (e.message !== "cancelled") A.dspFailed(); });
      return h;
    }
    function wantBeats() { for (const c of X.mix.clips) if (ready(c.rec)) hears(X.recs.get(c.rec), c.a, c.b); }
    // beats a minute in part of a recording, or null: 0 means it was looked for and there's none
    function tempo(rec, a, b) {
      if (!rec || !rec.beats || !rec.heard.some((h) => h.res && h.a <= a + 1 && h.b >= b - 1)) return null;
      const g = [];
      for (let i = 1; i < rec.beats.length; i++) if (rec.beats[i - 1] >= a && rec.beats[i] <= b) g.push(rec.beats[i] - rec.beats[i - 1]);
      if (g.length < 8) return 0;
      const mid = g.slice().sort((p, q) => p - q)[g.length >> 1], even = g.filter((v) => Math.abs(v / mid - 1) < 0.1);
      return 60 * even.length / even.reduce((p, v) => p + v, 0);
    }

    /* ==================================================== songs come in */
    function addItem(o) {
      const same = X.mix.bin.find((i) => i.rec === o.rec && Math.abs(i.a - o.a) < 0.01 && Math.abs(i.b - o.b) < 0.01 && i.name === o.name && JSON.stringify(i.parts || 0) === JSON.stringify(o.parts || 0));
      if (same) return same;
      const taken = new Set(X.mix.bin.map((i) => i.col));
      let col = 0;
      while (taken.has(col)) col++;
      const it = { ...o, id: ++X.mix.n, col };
      for (const k of ["fx", "parts"]) if (!it[k]) delete it[k];
      X.mix.bin.push(it);
      return it;
    }
    // Puts a song on the timeline at time t, on that track or the nearest one with room. Returns its pieces.
    function place(it, t, track, o = {}) {
      const mix = o.mix || X.mix;
      const parts = it.parts || [{ a: it.a, b: it.b }], fx = it.fx || {}, speed = fx.speed || 1, len = parts.reduce((s, p) => s + p.b - p.a, 0) / speed, added = [];
      const id = o.exact ? track : M.roomOn(mix, track, t, len);
      parts.forEach((p, k) => {
        const f = { ...fx };
        if (k) delete f.fi;
        if (k < parts.length - 1) delete f.fo;
        added.push(M.put(mix, { track: id, rec: it.rec, item: it.id, a: p.a, b: p.b, at: t, of: { a: it.a, b: it.b }, fx: Object.keys(f).length ? f : null }));
        t += (p.b - p.a) / speed;
      });
      return added;
    }
    const endOfTrack = (id) => M.on(X.mix, id).reduce((m, c) => Math.max(m, M.endOf(c)), 0);
    // after songs came in: where to look, and a place of its own in History
    let keeping = Promise.resolve();
    function arrived(added, first) {
      if (added.length) { X.sel = new Set(added.map((c) => c.id)); X.mark = null; X.track = added[0].track; }
      if (!X.id) { X.id = H.newId(); X.created = Date.now(); X.exported = 0; }
      A.changed();
      if (first) fit();
      else if (added.length) A.reveal(added[0].at, Math.max(...added.map(M.endOf)));
      A.playAgain();
      const recs = [...X.recs.values()];
      keeping = keeping.then(async () => { await save(); for (const r of recs) await keep(r); await save(); await A.prune(); }).catch(() => {}).then(A.refreshRecent);
    }
    // New recordings go in as songs, one after the other: where they were dropped, or at the end of the first track.
    // got: what takeIn() gave for each
    function bring(got, where, library) {
      A.setMode("mix", true);
      const before = snapshot(), first = !has(), added = [], track = where ? where.track : X.mix.tracks[0].id, back = got.find((g) => g.found);
      let t = where ? where.t : endOfTrack(track);
      for (const { rec, found } of got) {
        if (found) continue;
        const item = addItem({ rec: rec.id, a: 0, b: rec.dur, name: rec.title });
        if (library) continue;
        const ps = place(item, t, track);
        t = Math.max(...ps.map(M.endOf));
        added.push(...ps);
      }
      if(first && added.length && $("starterTemplate").value) {
        root.TBStudio.addTemplate(X.mix,$("starterTemplate").value,outputLength());
        $("starterTemplate").value="";
      }
      if (snapshot() !== before) { A.record(before); if (first) newTitle(); }
      arrived(added, first);
      if (library) { status("Library ready. Choose Excerpt to preview a song and append the part you want."); return; }
      if (back) status(`Got "${back.rec.title}" back. Its pieces play again.`); else tellAdded(added, first);
    }
    // Decodes all of them first, so adding them is one step to undo.
    async function addFiles(files, { where, lost, arrange, library } = {}) {
      if (!files.length) return;
      if (!$("busy").hidden) { status("Still busy with the last one. Try again in a moment.", "warn"); return; }
      const me = X.epoch, got = [], bad = [];
      for (const [k, f] of files.entries()) {
        A.busy("Adding " + f.name, files.length > 1 ? `${k + 1} of ${files.length}` : "Decoding audio…");
        try {
          const buf = await A.loadAudio(f, f.name, PIECEWISE);
          if (X.epoch !== me) return;
          got.push(await takeIn(buf, { kind: "file", name: f.name, title: A.stripExt(f.name), fileSize: f.size }, { blob: f, lost }));
        } catch (e) { bad.push(e.message.includes(f.name) ? e.message : `"${f.name}": ${e.message}`); }
        if (X.epoch !== me) return;
      }
      A.unbusy();
      if (got.length) bring(got, where, library);
      if (bad.length) status(bad.length > 1 ? `${bad.length} files couldn't be added. ${bad[0]}` : bad[0], "warn");
      if (arrange && got.length && has()) openRoutine(bad.join(" "));
    }
    // audio from a link, already decoded
    async function addAudio(buf, src, blob, lost) {
      const me = X.epoch;
      try {
        const got = await takeIn(buf, src, { blob, lost });
        if (X.epoch !== me) return;
        A.unbusy();
        bring([got]);
      } catch (e) { A.unbusy(); status(e.message, "warn"); }
    }
    function tellAdded(added, first) {
      const n = new Set(added.map((c) => c.item)).size;
      if (!n) return;
      status(first && n === 1 ? `Added “${nameOf(added[0])}”. Add another song and drag its title onto Track 2 to layer them.`
        : `Added ${n === 1 ? `“${nameOf(added[0])}”` : plural(n, "song", "songs")}. Drag a title to move a piece, or drag across the waveform to highlight a stretch.`);
    }
    // Songs or sections from the other tabs, end to end. list: [{ name, a, b, ranges, fx }], xf: how much they overlap
    async function receive(open, list, { xf = 0, match = false } = {}) {
      list = list.filter((p) => p.ranges.length);
      if (!list.length) return;
      const me = X.epoch;
      A.busy("Sending to the mix", open.src.title || "");
      try {
        const buf = open.long || { chans: open.chans, sampleRate: open.sr, numberOfChannels: open.chans.length, length: open.chans[0].length, duration: open.dur };
        const got = await takeIn(buf, open.src, { prep: open.prep, blob: open.blob, aid: open.aid, size: open.size });
        if (X.epoch !== me) return;
        A.unbusy();
        A.setMode("mix", true);
        const before = snapshot(), first = !has(), added = [], track = X.mix.tracks[0].id;
        let end = endOfTrack(track);
        list.forEach((p, k) => {
          const { sil, ...fx } = p.fx || {}; // shortened silences are gone from the ranges already
          for (const j of ["fi", "fo"]) if (fx[j] == null) delete fx[j];
          const it = addItem({ rec: got.rec.id, a: p.a, b: p.b, name: p.name, fx: Object.keys(fx).length ? fx : null, parts: p.ranges.length > 1 || p.ranges[0].a !== p.a || p.ranges[0].b !== p.b ? p.ranges : null });
          const ps = place(it, end, track, { exact: true });
          if (k && xf) { // the crossfade becomes an overlap
            const was = added[added.length - 1], over = Math.min(xf, M.lenOf(was) / 2, M.lenOf(ps[0]) / 2);
            for (const c of ps) c.at -= over;
          }
          added.push(...ps);
          end = Math.max(...ps.map(M.endOf));
        });
        if (match && first) X.mix.match = true;
        A.record(before);
        if (first) newTitle();
        arrived(added, first);
        status(`${plural(list.length, "piece", "pieces")} from “${open.src.title || "the recording"}” ${list.length === 1 ? "is" : "are"} in the mix. Drag a title onto another track to layer it.`);
      } catch (e) { A.unbusy(); status("Couldn't add that to the mix: " + e.message, "warn"); }
    }
    // three of the demo songs, layered, to try things on: always a mix of its own
    async function demoMix() {
      if (isOpen()) { await save(); reset(); }
      const me = X.epoch;
      A.busy("Building a demo mix", "Five short instrumentals…");
      await A.sleep(30);
      try {
        const d = TD.generate(), buf = { chans: d.channels, sampleRate: d.sampleRate, numberOfChannels: 2, length: d.length, duration: d.length / d.sampleRate };
        const { rec } = await takeIn(buf, { kind: "demo", name: "demo", title: "Demo compilation" });
        if (X.epoch !== me) return;
        A.unbusy();
        A.setMode("mix", true);
        const before = snapshot(), its = [0, 3, 4].map((k) => { const s = d.truth[k]; return addItem({ rec: rec.id, a: s.start, b: s.end, name: TD.PRESETS[k].title }); });
        const [t1, t2] = X.mix.tracks.map((t) => t.id), p = place(its[0], 0, t1)[0];
        const q = place(its[1], M.endOf(p) - 12, t2)[0], z = place(its[2], M.endOf(q) - 8, t1)[0];
        A.record(before);
        newTitle("Demo mix");
        arrived([q], true);
        status(`Songs overlap at ${fmtShort(q.at)} and ${fmtShort(z.at)}. Press Space to hear them blend. Drag a title to move a piece or the waveform to highlight a stretch.`);
      } catch (e) { A.unbusy(); status("Couldn't build the demo mix: " + e.message, "warn"); }
    }
    function newTitle(name) { const el = $("tagAlbum"); if (!el.value.trim()) { el.value = name || "My mix"; A.syncExport(); } }

    // while the mix is empty: what the recording that's open in the other two tabs has to offer
    function renderWelcome() {
      const empty = !isOpen();
      $("mixWelcome").hidden = !empty;
      $("app").classList.toggle("mix-empty", empty);
      if (!empty) return;
      const text = A.offer(), b = $("mixUse");
      b.hidden = !text;
      b.querySelector("span").textContent = text;
    }

    /* ======================================================== where things are */
    const timeAt = (x) => { const { W } = A.size(), v = S.view; return v.t0 + (x / W) * (v.t1 - v.t0); };
    function lanes() {
      const n = X.mix.tracks.length, room = Math.max(1, A.size().H - RULER), h = clamp(Math.floor(room / Math.max(2, n)), 46, 104);
      X.scroll = clamp(X.scroll, 0, Math.max(0, n * h - room));
      return { n, h, room, top: (i) => i * h - X.scroll };
    }
    // where the pieces of track i are drawn: from y0 to y1, their sound from b0 on
    function box(i, L) { const y0 = L.top(i) + 2, y1 = y0 + L.h - 5; return { y0, y1, b0: y0 + HEAD }; }
    const vToY = (b, v) => b.y1 - 4 - v * (b.y1 - b.b0 - 8);
    const yToV = (b, y) => clamp((b.y1 - 4 - y) / (b.y1 - b.b0 - 8), 0, 1);
    const volumeAt = (c, t) => (c.line && c.line.length ? D.lineAt(c.line, t) : D.FLAT);
    const dbText = (v) => { const g = D.lineGain(v), db = 20 * Math.log10(g || 1e-9); return v <= 0.02 ? "silent" : (db > 0.05 ? "+" : db < -0.05 ? "−" : "") + Math.abs(db).toFixed(1) + " dB"; };

    // what's under the mouse: a volume point, a piece's end, its volume line, the piece, its track, or nothing
    function hit(x, y) {
      const L = lanes();
      if (y >= L.room) return { kind: "ruler" };
      const k = Math.floor((y + X.scroll) / L.h), tr = X.mix.tracks[k];
      if (!tr) return { kind: "below" };
      const b = box(k, L), out = { track: tr, b };
      const near = M.on(X.mix, tr.id).map((c) => ({ c, x0: A.tToX(c.at), x1: A.tToX(M.endOf(c)) })).filter((p) => x >= p.x0 - 6 && x <= p.x1 + 6)
        .sort((p, q) => X.sel.has(q.c.id) - X.sel.has(p.c.id) || q.c.at - p.c.at);
      for (const { c } of near) {
        const i = (c.line || []).findIndex((p) => M.seen(c, p) && Math.abs(A.tToX(M.toMix(c, p.t)) - x) <= 7 && Math.abs(vToY(b, p.v) - y) <= 7);
        if (i >= 0) return { ...out, kind: "point", c, i };
      }
      let best = null;
      for (const { c, x0, x1 } of near) for (const [side, e] of [["a", x0], ["b", x1]]) {
        const d = Math.abs(x - e), inside = side === "a" ? x >= e : x <= e;
        if (d <= Math.min(inside ? 7 : 4, (x1 - x0) / 3)) { const w = d + (inside ? 0 : 5); if (!best || w < best.w) best = { w, c, side }; }
      }
      if (best) return { ...out, kind: "end", c: best.c, side: best.side };
      const p = near.find((q) => x >= q.x0 && x <= q.x1);
      if (!p) return { ...out, kind: "lane" };
      // the line takes points once its piece is selected, so nobody adds one by accident
      return { ...out, kind: X.sel.has(p.c.id) && y >= b.b0 && Math.abs(vToY(b, volumeAt(p.c, M.toRec(p.c, timeAt(x)))) - y) <= 5 ? "line" : "piece", c: p.c };
    }

    /* ============================================================ drawing */
    const rise = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0, 1));
    // One hit area per visible join, away from the title's trim handles.
    const joinButtons = [];
    function draw(ctx) {
      joinButtons.length = 0;
      const { W } = A.size(), C = A.colours(), L = lanes(), heard = M.audible(X.mix), ends = M.edges(X.mix), v = S.view;
      if (!isOpen()) return;
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, W, L.room); ctx.clip();
      const peak = Math.max(0.05, ...X.mix.clips.map((c) => { const r = X.recs.get(c.rec); return r && r.prep ? r.prep.peak : 0; }));
      X.mix.tracks.forEach((tr, i) => {
        const y = L.top(i);
        if (y > L.room || y + L.h < 0) return;
        if (tr.id === X.track) { ctx.fillStyle = rgba(C.ink, 0.035); ctx.fillRect(0, y, W, L.h - 1); }
        ctx.fillStyle = C.lineSoft; ctx.fillRect(0, y + L.h - 1, W, 1);
        const list = M.on(X.mix, tr.id), b = box(i, L);
        for (const on of [false, true]) for (const c of list) if (X.sel.has(c.id) === on) drawPiece(ctx, c, b, { C, W, v, peak, e: ends.get(c.id), on, quiet: !heard.has(tr.id), gain: tr.gain || 0 });
        if (X.mark && X.mark.track === tr.id) {
          const xa = A.tToX(X.mark.t0), w = Math.max(1, A.tToX(X.mark.t1) - xa);
          ctx.fillStyle = rgba(C.sel, 0.25); ctx.fillRect(xa, y, w, L.h - 1);
          ctx.fillStyle = C.sel; ctx.fillRect(xa, y, 1.5, L.h - 1); ctx.fillRect(xa + w - 1.5, y, 1.5, L.h - 1);
        }
        if (!tr.effects && !drag && heard.has(tr.id)) {
          let last = -Infinity;
          for (let k=1; k<list.length; k++) {
            const p = list[k-1], c = list[k], gap = c.at-M.endOf(p);
            const x = Math.round(A.tToX(c.at-gap/2)), mid = b.y1-11;
            if (x < 12 || x > W-12 || x-last < 32 || gap > 6 || M.follows(p,c)) continue;
            last = x;
            joinButtons.push({x, y:mid, track:tr.id, after:p.id});
            ctx.save();
            ctx.fillStyle = C.panel; ctx.strokeStyle = C.accent;
            ctx.beginPath(); ctx.roundRect(x-12,mid-9,24,18,4); ctx.fill(); ctx.stroke();
            ctx.fillStyle = C.accent; ctx.font = "bold 14px " + C.font;
            ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("⇄",x,mid-1);
            ctx.restore();
          }
        }
      });
      forms.drawCues(ctx, W, L.room);
      if (!has()) {
        ctx.fillStyle = C.muted; ctx.font = `13px ${C.font}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("Choose Excerpt in the library to start your routine.", W / 2, L.top(0) + L.h / 2);
        ctx.textAlign = "left";
      }
      ctx.restore();
    }
    function drawPiece(ctx, c, b, { C, W, v, peak, e, on, quiet, gain }) {
      const xa = A.tToX(c.at), xb = A.tToX(M.endOf(c));
      if (xb < -3 || xa > W + 3) return;
      const rec = X.recs.get(c.rec), it = itemOf(c), col = C.pal[(it ? it.col : 0) % 8], x0 = Math.max(-4, xa), w = Math.max(2, Math.min(W + 4, xb) - x0), dim = quiet ? 0.4 : 1;
      ctx.save();
      ctx.beginPath(); ctx.rect(x0, b.y0, w, b.y1 - b.y0); ctx.clip();
      ctx.globalAlpha = dim;
      ctx.fillStyle = rgba(col, on ? 0.26 : 0.13); ctx.fillRect(x0, b.y0, w, b.y1 - b.y0);
      ctx.fillStyle = rgba(col, on ? 0.62 : 0.34); ctx.fillRect(x0, b.y0, w, HEAD - 1);
      const from = Math.max(0, Math.floor(xa)), n = Math.min(W, Math.ceil(xb)) - from, mid = (b.b0 + b.y1) / 2, half = (b.y1 - b.b0) / 2 - 1;
      const len = M.lenOf(c), fade = (t) => (e.in.len ? rise((t - c.at) / e.in.len) : 1) * (e.out.len ? rise((c.at + len - t) / e.out.len) : 1);
      if (rec && rec.prep && n > 0) {
        // the sound, drawn as loud as it will be
        const s = (v.t1 - v.t0) / W, d = A.columns(M.toRec(c, v.t0 + from * s), M.toRec(c, v.t0 + (from + n) * s), n, rec);
        const known = X.mix.match && A.knownLoud(hearing(c), rec), g0 = D.dbToGain(((c.fx && c.fx.gain) || 0) + gain + (known ? D.matchDb(known.lufs) : 0)), amp = (half * 0.95) / peak;
        const g = new Float32Array(n);
        for (let x = 0; x < n; x++) { const t = v.t0 + (from + x + 0.5) * s; g[x] = g0 * amp * fade(t) * (c.line ? D.lineGain(D.lineAt(c.line, M.toRec(c, t))) : 1); }
        ctx.fillStyle = col;
        for (const pass of [0, 1]) {
          ctx.globalAlpha = dim * (pass ? 0.95 : 0.45);
          for (let x = 0; x < n; x++) {
            if (!d.has[x]) continue;
            if (pass) { const r = Math.min(half, Math.min(d.rm[x], Math.max(-d.mn[x], d.mx[x])) * g[x]); ctx.fillRect(from + x, mid - r, 1, Math.max(1, r * 2)); }
            else { const y1 = mid - Math.min(half, d.mx[x] * g[x]), y2 = mid + Math.min(half, -d.mn[x] * g[x]); ctx.fillRect(from + x, y1, 1, Math.max(1, y2 - y1)); }
          }
        }
        // beats, once there's room between them
        const bt = rec.beats, px = 1 / s / M.speedOf(c);
        if (bt && bt.length > 1) {
          ctx.globalAlpha = dim * 0.5; ctx.fillStyle = C.ink;
          const t1 = M.toRec(c, v.t0 + (from + n) * s);
          for (let i = Math.max(0, M.nearest(bt, M.toRec(c, v.t0 + from * s)) - 1); i < bt.length && bt[i] <= Math.min(c.b, t1 + 1); i++) {
            if (bt[i] < c.a || (i && (bt[i] - bt[i - 1]) * px < 6)) continue;
            const bx = Math.round(A.tToX(M.toMix(c, bt[i])));
            ctx.fillRect(bx, b.y1 - 6, 1, 6);
            if (X.mix.counts && !c.effect && i + 1 < bt.length && (bt[i+1]-bt[i])*px >= 17) {
              const count = root.TBForms.countAt(X.mix,c,bt,i);
              ctx.font = "bold 11px " + C.mono;
              ctx.globalAlpha = 1;
              ctx.fillStyle = C.panel; ctx.fillRect(bx+1,b.y1-15,12,14);
              ctx.fillStyle = count === 1 ? C.sel : C.ink;
              ctx.fillText(String(count),bx+3,b.y1-4);
              ctx.fillStyle = C.ink; ctx.globalAlpha = dim*.5;
            }
          }
        }
      } else if (!rec || rec.missing) { ctx.globalAlpha = dim; ctx.fillStyle = A.hatch(ctx); ctx.fillRect(x0, b.b0, w, b.y1 - b.b0); }

      // how it comes in and goes out
      for (const [q, x, dir] of [[e.in, xa, 1], [e.out, xb, -1]]) {
        const fw = q.len * W / (v.t1 - v.t0);
        if (fw < 3) continue;
        ctx.beginPath(); ctx.moveTo(x, b.y1);
        for (let k = 0; k <= 24; k++) ctx.lineTo(x + dir * fw * k / 24, b.y1 - rise(k / 24) * (b.y1 - b.b0));
        ctx.lineWidth = 1.2; ctx.strokeStyle = C.ink; ctx.globalAlpha = dim * 0.55; ctx.stroke();
        ctx.lineTo(x, b.b0); ctx.closePath(); ctx.fillStyle = C.well; ctx.globalAlpha = dim * 0.4; ctx.fill();
      }

      // Show muted audio separately from its editable volume line.
      for (const s of c.silences || []) {
        const left = Math.max(x0, A.tToX(M.toMix(c, s.a))), right = Math.min(x0 + w, A.tToX(M.toMix(c, s.b)));
        if (left >= right) continue;
        ctx.globalAlpha = dim;
        ctx.fillStyle = C.well; ctx.fillRect(left, b.b0, right - left, b.y1 - b.b0);
        ctx.fillStyle = A.hatch(ctx); ctx.fillRect(left, b.b0, right - left, b.y1 - b.b0);
        ctx.fillStyle = C.muted;
        if (right - left >= 52) {
          ctx.font = `600 11px ${C.font}`; ctx.textBaseline = "middle"; ctx.textAlign = "center";
          ctx.fillText("Silent", (left + right) / 2, mid + 4);
          ctx.textAlign = "left";
        } else ctx.fillRect(left, mid, right - left, 1);
      }

      // the volume line and its points
      const hot = hover && hover.c && hover.c.id === c.id && (hover.kind === "line" || hover.kind === "point"), yAt = (x) => vToY(b, volumeAt(c, M.toRec(c, v.t0 + (x / W) * (v.t1 - v.t0))));
      ctx.globalAlpha = dim * (on || hot || c.line ? 0.95 : 0.4);
      ctx.strokeStyle = C.ink; ctx.lineWidth = hot ? 2 : 1.3;
      ctx.beginPath(); ctx.moveTo(x0, yAt(x0));
      const dots = (c.line || []).filter((p) => M.seen(c, p)).map((p) => [A.tToX(M.toMix(c, p.t)), vToY(b, p.v)]);
      for (const [x, y] of dots) ctx.lineTo(x, y);
      ctx.lineTo(x0 + w, yAt(x0 + w)); ctx.stroke();
      for (const [x, y] of dots) { ctx.beginPath(); ctx.arc(clamp(x, xa + 3, xb - 3), y, on || hot ? 4 : 3, 0, Math.PI * 2); ctx.fillStyle = C.well; ctx.globalAlpha = dim; ctx.fill(); ctx.lineWidth = 1.6; ctx.stroke(); }

      // The title strip moves the piece. Its two short handles trim it.
      ctx.globalAlpha = dim;
      ctx.fillStyle = C.ink;
      if (xb - xa > 16) {
        ctx.fillRect(xa + 3, b.y0 + 3, 2, HEAD - 6);
        ctx.fillRect(xb - 5, b.y0 + 3, 2, HEAD - 6);
      }
      ctx.font = `600 10.5px ${C.font}`; ctx.textBaseline = "middle";
      const sp = M.speedOf(c), text = nameOf(c) + (sp !== 1 ? `  ${+sp.toFixed(2)}×` : "") + (rec && rec.missing ? "  (audio missing)" : ""), tx = Math.max(4, xa + 9);
      if (xb - tx > 22) {
        ctx.beginPath(); ctx.rect(tx, b.y0, xb - tx - 7, HEAD); ctx.clip();
        ctx.fillText(text, tx, b.y0 + 7.5);
      }
      ctx.restore();
      ctx.strokeStyle = on ? C.ink : rgba(col, 0.8); ctx.lineWidth = on ? 1.6 : 1; ctx.globalAlpha = dim;
      ctx.strokeRect(x0 + 0.5, b.y0 + 0.5, w - 1, b.y1 - b.y0 - 1);
      ctx.globalAlpha = 1;
    }
    function overlay(g) { // drawn on every frame, above the tracks
      if (X.guide == null) return;
      const x = Math.round(A.tToX(X.guide)), C = A.colours();
      g.fillStyle = C.sel; g.fillRect(x, 0, 1.5, A.size().H - RULER);
    }
    function drawOverview(ctx, OW, OH) {
      const C = A.colours(), n = X.mix.tracks.length, h = (OH - 14) / Math.max(2, n), d = span(), heard = M.audible(X.mix);
      for (const c of X.mix.clips) {
        const it = itemOf(c), i = trackNo(c.track), on = X.sel.has(c.id);
        ctx.fillStyle = rgba(C.pal[(it ? it.col : 0) % 8], !heard.has(c.track) ? 0.25 : on ? 1 : 0.65);
        ctx.fillRect((c.at / d) * OW, 3 + i * h, Math.max(1, (M.lenOf(c) / d) * OW - 1), Math.max(2, h - 2));
      }
      if (OW && X.mix.clips.length) {
        const y = root.TBStudio.energy(job().jb,X.recs,OW,d);
        y.forEach((v,k)=>{
          if (!v) return;
          ctx.fillStyle = root.TBStudio.color(v);
          ctx.fillRect(k,OH-2-8*v,1,8*v);
        });
      }
    }
    function fit() { A.setView(0, Math.max(8, length() * 1.03)); }

    /* ======================================================== mouse */
    let drag = null, hover = null, panTimer = 0;
    const spot = (e) => { const r = wave.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    function select(ids) { X.sel = new Set(ids); }
    // how near counts as near, in seconds, and what there is to snap to
    const snapTo = (skip) => ({ skip, near: Math.max(0.005, 9 * (S.view.t1 - S.view.t0) / A.size().W), beats, playhead: P.plan ? null : S.playhead });
    const joinedAfter = (mix, c) => { const l = M.on(mix, c.track); return l.slice(l.indexOf(c)).map((o) => o.id); };

    // Use the same priorities for the cursor and the actual gesture. Shift can
    // start a selection even on the playhead, a handle or a volume point.
    function target(e, x, y) {
      const h = hit(x, y);
      if (e.shiftKey && h.track) return { ...h, kind: "mark" };
      if ((e.ctrlKey || e.metaKey) && h.c) return { ...h, kind: "toggle" };
      const transition = joinButtons.find((b) => b.track === h.track?.id && Math.abs(x-b.x)<=12 && Math.abs(y-b.y)<=9);
      if (transition) return {kind:"transition",...transition};
      const title = h.c && y >= h.b.y0 && y < h.b.b0;
      const handle = title && h.kind === "end" && y >= 9;
      if (h.kind === "ruler" || (!handle && Math.abs(x - A.tToX(S.playhead)) <= 6)) return { kind: "seek" };
      if (h.kind === "end") h.edge = h.side === "a" ? h.c.at : M.endOf(h.c);
      if (h.kind === "lane" || (!title && (h.kind === "piece" || h.kind === "end"))) h.kind = "mark";
      return h;
    }
    const seekTime = (x) => S.view.t0 === 0 && x <= 6 ? 0 : Math.max(0, timeAt(x));

    function down(e) {
      closeMenu();
      if (!isOpen() || drag || e.button !== 0 || !$("busy").hidden) return;
      const { x, y } = spot(e), h = target(e, x, y), t = Math.max(0, timeAt(x));
      if (h.kind === "transition") { openRoutine("",{ after:h.after, track:h.track }); return; }
      wave.setPointerCapture(e.pointerId);
      X.join = null;
      const base = { x0: x, y0: y, t, moved: false, last: { x, y, alt: e.altKey } };
      if (h.kind === "seek") {
        // Pause once while dragging instead of rebuilding audio on every move.
        drag = { ...base, kind: "seek", was: S.playhead, resume: !!P.plan && !P.loop };
        if (P.plan) A.stopPlay();
        wave.style.cursor = "grabbing";
        A.seek(seekTime(x));
        return;
      }
      if (h.track) X.track = h.track.id;
      if (h.kind === "mark") {
        drag = { ...base, kind: "mark", track: h.track.id, was: X.mark, id: h.c?.id, edge: h.edge };
        wave.style.cursor = "text";
        return;
      }
      if (!h.c) { drag = { ...base, kind: "pan", v0: { ...S.view } }; wave.style.cursor = "grabbing"; return; }
      const c = h.c;
      if (h.kind === "toggle") { if (X.sel.has(c.id)) X.sel.delete(c.id); else X.sel.add(c.id); X.mark = null; refresh(); return; }
      base.before = snapshot();
      if (!X.sel.has(c.id)) select([c.id]);
      X.mark = null;
      if (h.kind === "point" || h.kind === "line") {
        const at = M.toRec(c, t);
        drag = { ...base, kind: "point", id: c.id, i: h.i, add: h.kind === "line" ? { t: at, v: volumeAt(c, at) } : null, track: trackNo(c.track) };
        if (drag.add) { drag.i = M.addPoint(c, at, drag.add.v); drag.moved = true; }
      } else if (h.kind === "end") drag = { ...base, kind: "trim", id: c.id, side: h.side, edge: h.edge };
      else drag = { ...base, kind: "move", main: c.id, ids: [...X.sel] };
      refresh();
    }
    function move(e) {
      const { x, y } = spot(e), t = Math.max(0, timeAt(x));
      if (!isOpen()) return;
      S.hoverT = t;
      if (drag) { drag.last = { x, y, alt: e.altKey }; step(); nudgeView(); return; }
      const h = target(e, x, y), was = hover;
      hover = h;
      $("hoverTime").textContent = fmt(t) + (h.kind === "point" ? " · " + dbText(h.c.line[h.i].v) : h.kind === "line" ? " · " + dbText(volumeAt(h.c, M.toRec(h.c, t))) : "");
      if (h.kind === "transition") $("hoverTime").textContent = "Edit transition";
      wave.style.cursor = { transition:"pointer", point: "pointer", line: "copy", end: "ew-resize", piece: "grab", mark: "text", seek: "grab", toggle: "pointer", below: "default" }[h.kind];
      const key = (q) => q && (q.kind === "line" || q.kind === "point") && q.c.id;
      if (key(h) !== key(was)) A.redraw(); else A.redraw(true);
    }
    // carry out what the mouse is doing, starting over from how things were when it went down
    function step() {
      const d = drag, { x, y, alt } = d.last, t = Math.max(0, timeAt(x)), snap = X.snap && !alt;
      if (d.kind === "seek") {
        d.moved = true;
        A.seek(seekTime(x));
        $("hoverTime").textContent = fmt(S.playhead);
        return;
      }
      if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 4) return;
      d.moved = true;
      X.guide = null;
      if (d.kind === "pan") { const s = d.v0.t1 - d.v0.t0, dt = ((x - d.x0) / A.size().W) * s; A.setView(d.v0.t0 - dt, d.v0.t1 - dt); return; }
      if (d.kind === "mark") {
        const at = (q) => { const c = M.on(X.mix, d.track).find((p) => p.at <= q && M.endOf(p) >= q), s = snap && c ? M.snapEdge(X.mix, c, q, snapTo([])) : null; return s ? s.at : q; };
        const p = at(d.t), q = at(t);
        X.mark = { track: d.track, t0: Math.min(p, q), t1: Math.max(p, q) };
        $("hoverTime").textContent = `${fmt(X.mark.t0, 2)} to ${fmt(X.mark.t1, 2)} · ${fmt(X.mark.t1 - X.mark.t0, 2)}`;
        A.redraw();
        return;
      }
      X.mix = JSON.parse(d.before).mix;
      const L = lanes(), row = clamp(Math.floor((y + X.scroll) / L.h), 0, L.n);
      if (d.kind === "place") {
        if (y < 0 || y > L.room || x < 0 || x > A.size().W) { d.ids = null; rows(); A.redraw(); return; }
        while (X.mix.tracks.length <= row) M.addTrack(X.mix);
        const c = place(X.mix.bin.find((i) => i.id === d.item), t, X.mix.tracks[row].id), ids = c.map((p) => p.id), s = snap ? M.snapMove(X.mix, c[0], t, snapTo(ids)) : null;
        if (s) { M.move(X.mix, ids, s.at - c[0].at, 0); X.guide = s.line; }
        d.ids = ids;
        select(ids);
      } else if (d.kind === "move") {
        const c = M.get(X.mix, d.main), want = Math.max(0, c.at + t - d.t), s = snap ? M.snapMove(X.mix, c, want, snapTo(d.ids)) : null;
        M.move(X.mix, d.ids, (s ? s.at : want) - c.at, row - trackNo(c.track));
        X.guide = s ? s.line : null;
        $("hoverTime").textContent = `starts at ${fmt(M.get(X.mix, d.main).at)}`;
      } else if (d.kind === "trim") {
        const c = M.get(X.mix, d.id), was = { at: c.at, end: M.endOf(c) }, ripple = X.close && d.side === "b";
        const s = snap ? M.snapEdge(X.mix, c, t, snapTo(ripple ? joinedAfter(X.mix, c) : [c.id])) : null;
        M.trim(X.mix, d.id, d.side, M.toRec(c, s ? s.at : t), X.recs.get(c.rec).dur);
        M.settle(X.mix, d.id, was, ripple); // a trimmed start stays under the mouse; gaps close when it's let go
        X.guide = s ? s.line : null;
        $("hoverTime").textContent = `${fmt(M.lenOf(c), 2)} long`;
      } else if (d.kind === "point") {
        const c = M.get(X.mix, d.id), b = box(trackNo(c.track), L), i = d.add ? M.addPoint(c, d.add.t, d.add.v) : d.i;
        let vol = yToV(b, y);
        if (!alt && Math.abs(vToY(b, D.FLAT) - y) < 4) vol = D.FLAT;
        M.movePoint(c, i, M.toRec(c, t), vol);
        d.i = i;
        $("hoverTime").textContent = `${fmt(M.toMix(c, c.line[i].t))} · ${dbText(vol)}`;
      }
      rows();
      A.redraw();
    }
    // near the edge of the view, the timeline moves along
    function nudgeView() {
      if (panTimer || !drag || drag.kind === "pan") return;
      const push = () => {
        panTimer = 0;
        if (!drag || !drag.moved) return;
        const { W } = A.size(), { x, y } = drag.last, L = lanes(), over = x < 24 ? x - 24 : x > W - 24 ? x - (W - 24) : 0, down = y < 14 && y > -60 ? -1 : y > L.room - 10 && y < L.room + 60 ? 1 : 0;
        const scrollTracks = down && drag.kind !== "seek" && L.n * L.h > L.room;
        if ((!over || (drag.kind === "place" && !drag.ids)) && !scrollTracks) return;
        const s = S.view.t1 - S.view.t0, dt = clamp(over / 24, -3, 3) * s * 0.012;
        const view = S.view, scroll = X.scroll;
        if (over) A.setView(S.view.t0 + dt, S.view.t1 + dt);
        if (scrollTracks) $("trackList").scrollTop = X.scroll = clamp(X.scroll + down * 5, 0, L.n * L.h - L.room);
        if (view === S.view && scroll === X.scroll) return;
        step();
        panTimer = requestAnimationFrame(push);
      };
      panTimer = requestAnimationFrame(push);
    }
    function cancelDrag() {
      const d = drag;
      drag = null; X.guide = null; hover = null;
      wave.style.cursor = "";
      if (d.kind === "seek") {
        A.seek(d.was);
        if (d.resume) A.playJob(job, { at: d.was });
        return;
      }
      if (d.kind === "mark") X.mark = d.was;
      if (d.before) X.mix = JSON.parse(d.before).mix;
      if (d.sel) select(d.sel);
      rows();
      refresh();
    }
    function up(e) {
      if (!drag) return;
      if (e.type === "pointercancel" || (drag.kind === "place" && !drag.ids)) { cancelDrag(); return; }
      const d = drag;
      drag = null; X.guide = null; hover = null;
      wave.style.cursor = "";
      if (d.kind === "seek") {
        if (d.resume) A.playJob(job, { at: S.playhead });
        return;
      }
      if (d.kind === "pan") {
        if (!d.moved) { X.mark = null; select([]); A.seek(d.t); refresh(); }
        return;
      }
      if (d.kind === "mark") {
        if (!d.moved) { X.mark = null; select(d.id ? [d.id] : []); A.seek(d.edge ?? seekTime(d.x0)); }
        else if (!X.mark || X.mark.t1 - X.mark.t0 < 0.02) X.mark = null;
        else {
          select([]);
          const action = M.silenceAction(X.mix, X.mark);
          const hint = action ? `Click ${action === "restore" ? "Restore" : "Silence"} or press Enter to listen.` : "No audio on this track here.";
          status(`Marked ${fmt(X.mark.t1 - X.mark.t0, 2)} on ${trackName(d.track)}. ${hint}`);
        }
        refresh();
        return;
      }
      if (!d.moved) { // just a click
        if (d.kind === "move") { select([d.main]); A.seek(d.t); }
        if (d.kind === "trim") A.seek(d.edge);
        refresh();
        return;
      }
      if (d.kind === "trim" && d.side === "a") {
        const old = M.get(JSON.parse(d.before).mix, d.id);
        M.settle(X.mix, d.id, { at: old.at, end: M.endOf(old) }, X.close);
      }
      const ends = M.edges(JSON.parse(d.before).mix), done = commit(d.before);
      if (done && d.kind === "move") tellMove(d.ids, ends);
      if (done && d.kind === "place") { select(d.ids); X.track = M.get(X.mix, d.ids[0]).track; refresh(); tellMove(d.ids, ends); }
      if (done && d.kind === "point") { const c = M.get(X.mix, d.id); if (d.add && c.line && c.line.length <= 3) status("Added a volume point. Drag it up or down, and add more to shape the volume. Double-click removes one."); }
    }
    // say how a piece that was just put somewhere comes in
    function tellMove(ids, was) {
      const now = M.edges(X.mix), c = M.get(X.mix, ids[0]);
      if (!c || ids.length > 1) return;
      const e = now.get(c.id), o = was.get(c.id) || { in: {}, out: {} }, name = `“${nameOf(c)}”`;
      if (e.in.kind === "soft" && o.in.kind !== "soft") status(`${name} comes in quietly and rises over ${secs(e.in.len)}. Fade in, under Sound, changes that.`);
      else if (e.in.kind === "blend" || e.out.kind === "blend") status(`${name} blends with its neighbour over ${secs((e.in.kind === "blend" ? e.in : e.out).len)}.`);
      else status(`${name} is on ${trackName(c.track)} at ${fmt(c.at, 2)}.`);
    }
    const secs = (v) => `${+v.toFixed(1)} s`;
    function leave() { if (drag) return; S.hoverT = null; hover = null; $("hoverTime").textContent = ""; A.redraw(); }
    function dblclick(e) {
      if (!isOpen()) return;
      const { x, y } = spot(e), h = hit(x, y);
      if (h.kind === "point") edit(() => { M.dropPoint(M.get(X.mix, h.c.id), h.i); });
      else if (h.kind === "piece" || h.kind === "end") A.zoomTo(h.c.at, M.endOf(h.c));
    }
    function wheel(e) { // Alt+scroll, or scrolling over the track heads: up and down through the tracks
      if (!e.altKey) return false;
      $("trackList").scrollTop += e.deltaY * (e.deltaMode ? 30 : 1);
      return true;
    }

    /* ----------------------------------------------------- the right-click menu */
    const menu = $("mixMenu");
    function closeMenu() { menu.hidden = true; }
    function contextmenu(e) {
      if (!isOpen() || !$("busy").hidden) return;
      e.preventDefault();
      const { x, y } = spot(e), h = hit(x, y), t = Math.max(0, timeAt(x)), m = X.mark, inMark = m && h.track && m.track === h.track.id && t >= m.t0 && t <= m.t1;
      if (h.track) X.track = h.track.id;
      let list;
      if (inMark) {
        const loud = (db) => () => edit(() => { for (const c of M.on(X.mix, m.track)) { const a = Math.max(m.t0, c.at), b = Math.min(m.t1, M.endOf(c)); if (b - a > 0.05) M.rideStretch(c, M.toRec(c, a), M.toRec(c, b), db); } });
        const action = M.silenceAction(X.mix, m);
        list = [["Play this stretch", "Enter", playMark], [action === "restore" ? "Restore sound" : "Silence selection", "", toggleSilence, !action],
          ["Cut", "Ctrl+X", cut], ["Copy", "Ctrl+C", copy], ["Delete", "Delete", del], null, ["Quieter here", "", loud(-6)], ["Louder here", "", loud(3)]];
      } else if (h.c) {
        const c = h.c;
        if (!X.sel.has(c.id)) select([c.id]);
        const one = X.sel.size === 1;
        list = [["Split here", "S", () => splitAt([c], t)], ["Duplicate", "Ctrl+D", duplicate], ["Cut", "Ctrl+X", cut], ["Copy", "Ctrl+C", copy], ["Delete", "Delete", del], null,
          h.kind === "point" ? ["Remove this volume point", "", () => edit(() => { M.dropPoint(M.get(X.mix, c.id), h.i); })] : ["Add a volume point here", "", () => edit(() => { const p = M.get(X.mix, c.id), at = M.toRec(p, t); M.addPoint(p, at, volumeAt(p, at)); })],
          ["Remove all volume points", "", () => edit(() => { for (const p of picked()) delete p.line; }), !picked().some((p) => p.line)], null,
          ["Edit transition…", "", () => openRoutine("", { near: { id: c.id, t } }), !one || M.on(X.mix,c.track).length < 2],
          ["Arrange selected in sequence…", "", () => openRoutine("", { selected: true }), X.sel.size < 2],
          ["Smoother join", "J", smoother, !one || !M.joinOf(X.mix, c.id)],
          ["Select this and everything after", "", () => { select(X.mix.clips.filter((p) => p.at >= c.at - 1e-6).map((p) => p.id)); refresh(); }]];
      } else {
        list = [["Paste here", "Ctrl+V", () => { A.seek(t); paste(); }, !X.board], ["Add files here…", "", () => pickFiles({ where: h.track ? { t, track: h.track.id } : null })], ["Select everything", "Ctrl+A", selectAll, !has()]];
      }
      menu.textContent = "";
      for (const it of list) {
        if (!it) { menu.append(document.createElement("hr")); continue; }
        const b = document.createElement("button"), [text, key, fn, off] = it;
        b.type = "button"; b.setAttribute("role", "menuitem"); b.disabled = !!off; b.textContent = text;
        if (key) { const k = document.createElement("kbd"); k.textContent = key; b.append(k); }
        b.onclick = () => { closeMenu(); fn(); };
        menu.append(b);
      }
      menu.hidden = false;
      const r = menu.getBoundingClientRect();
      menu.style.left = Math.max(4, Math.min(e.clientX, window.innerWidth - r.width - 6)) + "px";
      menu.style.top = Math.max(4, Math.min(e.clientY, window.innerHeight - r.height - 6)) + "px";
      refresh();
    }
    document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, true);
    window.addEventListener("blur", closeMenu);

    /* ======================================================== editing */
    // The pieces something at time t is meant for: the selected ones there, or else the one on the track last clicked,
    // or else every one there.
    function under(t) {
      const there = X.mix.clips.filter((c) => c.at < t - 1e-6 && M.endOf(c) > t + 1e-6), sel = there.filter((c) => X.sel.has(c.id));
      if (sel.length) return sel;
      const mine = there.filter((c) => c.track === X.track);
      return mine.length ? mine.slice(-1) : there;
    }
    function splitAt(cs, t) {
      if (!cs.length) { status("Move the playhead onto a piece to split it there."); return; }
      const ids = cs.map((c) => c.id), made = [];
      let onBeat = false, at = t;
      edit(() => {
        for (const id of ids) {
          const c = M.get(X.mix, id), to = X.snap ? M.onBeat(c, t, beats) : t, d = M.split(X.mix, id, to);
          if (d) { made.push(d.id); at = to; onBeat = onBeat || to !== t; }
        }
        if (made.length) select(made);
      });
      status(!made.length ? "That spot is too close to the end of the piece, or inside a blend, to split it there." : onBeat ? `Split on the beat, at ${fmt(at)}.` : `Split at ${fmt(at)}.`, made.length ? "" : "warn");
    }
    const splitHere = () => splitAt(under(S.playhead), S.playhead);
    function trimHere(side) {
      const t = S.playhead, [c] = under(t);
      if (!c) { status("Move the playhead onto a piece first."); return; }
      const was = { at: c.at, end: M.endOf(c) };
      edit(() => {
        M.trim(X.mix, c.id, side, M.toRec(c, t), X.recs.get(c.rec).dur);
        M.settle(X.mix, c.id, was, X.close);
        select([c.id]);
      });
      const n = M.get(X.mix, c.id);
      if (side === "a" && n) A.seek(n.at);
      status(`“${nameOf(n)}” now ${side === "a" ? "starts" : "ends"} there. It's ${fmt(M.lenOf(n), 1)} long.`);
    }
    function copy() {
      const m = X.mark;
      X.board = m ? M.copyStretch(X.mix, m.track, m.t0, m.t1) : M.board(X.mix, picked());
      if (!X.board) { status("Select a piece or drag across the waveform to highlight a stretch to copy."); return false; }
      status(`Copied ${m ? fmt(m.t1 - m.t0, 1) : plural(X.board.clips.length, "piece", "pieces")}. Ctrl+V puts it at the playhead.`);
      return true;
    }
    function cut() { if (copy()) { del(); status("Cut. Ctrl+V puts it at the playhead."); } }
    function syncSilence() {
      const button = $("btnSilence"), action = M.silenceAction(X.mix, X.mark), restore = action === "restore";
      button.disabled = !action;
      button.querySelector("span").textContent = restore ? "Restore" : "Silence";
      button.querySelector("use").setAttribute("href", restore ? "#i-audible" : "#i-silence");
      button.title = action ? `${restore ? "Restore sound in" : "Silence"} only the highlight on ${trackName(X.mark.track)}. All timing stays the same.`
        : "Drag across one track to silence that section without moving any music";
    }
    function toggleSilence() {
      const m = X.mark, action = M.silenceAction(X.mix, m);
      if (!action) return;
      const restore = action === "restore";
      if (!edit(() => M.silenceStretch(X.mix, m, restore))) return;
      status(`${restore ? "Restored sound" : "Silenced the highlight"} on ${trackName(m.track)}. Timing unchanged. Enter plays the selection. Ctrl+Z undoes it.`);
    }
    function del() {
      const m = X.mark, n = X.sel.size;
      if (!m && !n) { status("Select a piece or drag across the waveform to highlight a stretch to delete."); return; }
      const done = edit(() => {
        if (m) { M.cutStretch(X.mix, m.track, m.t0, m.t1, X.close); X.mark = null; } else M.remove(X.mix, [...X.sel], X.close);
        select([]);
      });
      if (!done) { status("There's nothing to delete there."); return; }
      if (m) A.seek(m.t0);
      status((m ? `Deleted ${fmt(m.t1 - m.t0, 1)}` : `Deleted ${plural(n, "piece", "pieces")}`) + ". Ctrl+Z brings it back.");
    }
    function paste() {
      if (!X.board) { status("Nothing has been copied yet."); return; }
      const t = S.playhead, track = X.track && trackNo(X.track) >= 0 ? X.track : X.mix.tracks[0].id, len = X.board.len;
      if (!edit(() => { select(M.paste(X.mix, X.board, t, track, X.close).map((c) => c.id)); })) return;
      A.seek(t + len);
      status(`Pasted on ${trackName(M.get(X.mix, [...X.sel][0]).track)}. Ctrl+Z undoes it.`);
    }
    function duplicate() {
      const cs = picked(), m = X.mark;
      if (!cs.length && !m) { status("Select a piece to duplicate it."); return; }
      const b = m ? M.copyStretch(X.mix, m.track, m.t0, m.t1) : M.board(X.mix, cs), t = m ? m.t1 : Math.max(...cs.map(M.endOf)), track = m ? m.track : X.mix.tracks[Math.min(...cs.map((c) => trackNo(c.track)))].id;
      if (!b) return;
      edit(() => { X.mark = null; select(M.paste(X.mix, b, t, track, X.close).map((c) => c.id)); });
      A.reveal(t, t + b.len);
      status("Duplicated. The copy follows right after it.");
    }
    function selectAll() { select(X.mix.clips.map((c) => c.id)); X.mark = null; refresh(); status(`${plural(X.sel.size, "piece", "pieces")} selected. Drag a title to move them all.`); }
    function shiftBy(d) { // , and . move the selected pieces a hair
      if (!X.sel.size) { status("Select a piece to move it a little."); return; }
      edit(() => { M.move(X.mix, [...X.sel], d, 0); });
      status(`Moved ${Math.abs(d * 1000)} ms ${d < 0 ? "earlier" : "later"}. Starts at ${fmt(Math.min(...picked().map((c) => c.at)))}.`);
    }

    /* ------------------------------------------------------------- smoother joins */
    // Moves the cut between two pieces to the beats, near it on both sides, that sound most alike. Again: the next best.
    async function smoother() {
      const one = X.sel.size === 1 ? [...X.sel][0] : null, now = snapshot(), gone = () => S.mode !== "mix" || snapshot() !== now; // something else was done meanwhile
      let j = X.join && X.join.after === now ? X.join : null;
      if (!j) {
        const pair = (one && M.joinOf(X.mix, one)) || M.joinNear(X.mix, S.playhead, X.track ? [X.track] : []) || M.joinNear(X.mix, S.playhead, X.mix.tracks.map((t) => t.id));
        if (!pair) { status("Put two pieces side by side on one track first. This makes the join between them smoother."); return; }
        const [p, c] = pair;
        if (M.follows(p, c)) { status("These two already play straight through, as if they were never cut."); return; }
        if (!ready(p.rec) || !ready(c.rec)) { status("The audio of one of these pieces is missing.", "warn"); return; }
        const R = (q) => X.recs.get(q.rec), over = Math.max(0, M.endOf(p) - c.at), ta = p.b - (over / 2) * M.speedOf(p), tb = c.a + (over / 2) * M.speedOf(c);
        status("Listening for the smoothest place…");
        let x, y;
        try { x = await hears(R(p), ta - 6, ta + 6).wait; y = await hears(R(c), tb - 6, tb + 6).wait; } catch (e) { return; }
        if (gone()) return;
        const { lo, hi } = M.joinRoom(X.mix, p, c, (r) => X.recs.get(r).dur), pitch = (q) => (q.fx && q.fx.pitch) || 0;
        const list = M.joins(x, y, ta, tb, { lo, hi, turn: Math.round(pitch(c) - pitch(p)) });
        if (!list.length) { status("There's not enough music on both sides of this join to compare.", "warn"); return; }
        j = { ids: [p.id, c.id], list, k: -1, before: now, ta, tb };
      }
      const k = (j.k + 1) % j.list.length, base = JSON.parse(j.before).mix, [p, c] = j.ids.map((id) => M.get(base, id));
      const best = await M.fineTune(j.list[k], p, c, (r, from, n) => read(X.recs.get(r), from, n));
      if (gone()) return;
      M.setJoin(base, p, c, best.ta, best.tb, (r) => X.recs.get(r).dur);
      if (M.conflict(base)) { status(M.conflict(base), "warn"); return; }
      M.syncCues(base);
      if (X.join !== j) A.record(j.before); // going through the choices is one step to undo
      j.k = k;
      X.mix = base;
      j.after = snapshot();
      select([c.id]);
      A.changed();
      X.join = j;
      const at = (M.endOf(p) + c.at) / 2, moved = (d) => (Math.abs(d) < 0.005 ? "stays" : `moved ${Math.abs(d).toFixed(2)} s ${d < 0 ? "earlier" : "later"}`);
      A.reveal(Math.max(0, at - 2), at + 2);
      A.playJob(job, { at: Math.max(0, at - 1.6), len: 3.4 });
      status(`${best.beat ? "On the beat" : "Best match"}: the first piece's end ${moved(best.ta - j.ta)}, the second one's start ${moved(best.tb - j.tb)}. Press J for another (${j.k + 1} of ${j.list.length}).`);
    }

    /* ======================================================== sound */
    // what "Match volume" measures and the noise is learned from: the whole song the piece was taken from
    const hearing = (c) => A.hearing([{ a: c.of.a, b: c.of.b }], c.fx, null);
    function setSound(fn, before) {
      if (!X.sel.size) return;
      // while a slider moves, every step starts from how things were before it, so lengths and gaps never drift
      const initial = before || snapshot();
      if (before !== undefined) X.mix = JSON.parse(before).mix;
      for (const id of X.sel) {
        const c = M.get(X.mix, id), was = { at: c.at, end: M.endOf(c) }, f = { ...c.fx };
        fn(f);
        A.setFxOf(c, f);
        M.settle(X.mix, id, was, X.close);
      }
      if (rejectConflict(initial)) { A.changed(); A.playAgain(); return; }
      if (before === undefined) A.record(initial);
      A.changed();
      A.playAgain();
    }
    function applyToAll() {
      const c = picked()[0];
      if (!c) return;
      const f = JSON.stringify(c.fx || {});
      edit(() => {
        for (const q of M.on(X.mix, c.track).concat(X.mix.clips.filter((p) => p.track !== c.track))) { const was = { at: q.at, end: M.endOf(q) }; A.setFxOf(q, JSON.parse(f)); M.settle(X.mix, q.id, was, X.close); }
      });
      status(`All ${X.mix.clips.length} pieces now have the same sound settings. Ctrl+Z undoes it.`);
    }

    /* ==================================================== playing and saving */
    // The mix as a job for app.js: see M.job. Pieces whose audio is missing stay silent.
    function job(before = false, source = X.mix) {
      const mix = { ...source, clips: source.clips.filter((c) => ready(c.rec)) };
      if (before) {
        mix.match = false;
        mix.clips = mix.clips.map((c) => ({ ...c, fx: { speed: M.speedOf(c) } }));
      }
      const jb = M.job(mix, { recLen: (r) => X.recs.get(r).dur, edge: A.edgeFade() });
      const effects = new Set(mix.clips.filter((c) => c.effect).map((c) => c.id));
      for (const p of jb.parts) {
        p.src = X.recs.get(p.rec);
        const hear = A.hearing([{ a: p.of.a, b: p.of.b }], p.fx, null);
        p.loud = mix.match && !effects.has(p.ids[0]) ? hear : null;
        p.learn = hear.learn;
      }
      return { mix: true, jb, parts: jb.parts, long: jb.parts.some((p) => p.src.long) };
    }
    const likes = new Map();
    const need = {
      read: (p, o, len) => read(p.src, p.seg.a + o, len),
      gain: async (p) => (p.loud ? D.matchDb((await A.loudness(p.loud, p.src)).lufs) : 0),
      noise: async (p) => (p.learn ? (await A.learnNoise(p.learn, p.src)).power : null),
      like(pair) {
        const { a, b, n } = pair, key = [a.rec, a.seg.b, a.speed, a.fx.pitch || 0, b.rec, b.seg.a, b.speed, b.fx.pitch || 0, n].join();
        return A.once(likes, key, () => M.alike(pair, need.read));
      },
    };
    // what Fade in and Fade out come to for a piece when they're left on automatic
    function fadeHint(c) {
      const e = c && M.edges(X.mix).get(c.id);
      if (!e) return "";
      const over = (q) => `over ${secs(q.len)}`;
      const a = { soft: `comes in quietly ${over(e.in)}`, blend: `blends with the piece before it ${over(e.in)}`, through: "plays straight on from the piece before it", join: "joins the piece before it", plain: "starts at full volume" }[e.in.kind];
      const b = { soft: `sinks away ${over(e.out)}`, blend: `blends into the next piece ${over(e.out)}`, through: "plays straight on into the next piece", join: "joins the next piece", plain: "ends at full volume" }[e.out.kind];
      return a || b ? `Automatic: ${[a, b].filter(Boolean).join(" and ")}.` : "";
    }
    const hearings = () => { const seen = new Set(); return X.mix.clips.filter((c) => ready(c.rec)).map((c) => ({ hear: hearing(c), src: X.recs.get(c.rec) })).filter(({ hear, src }) => { const k = src.id + hear.key; return seen.has(k) ? false : seen.add(k); }); };
    const wantsMeasuring = () => X.mix.match || X.mix.clips.some((c) => c.fx && c.fx.nr);
    function playMark() { if (X.mark) A.playJob(job, { at: X.mark.t0, len: X.mark.t1 - X.mark.t0 }); }
    // what won't be in the file, or null
    function notes() {
      const lost = X.mix.clips.filter((c) => !ready(c.rec)).length, solo = X.mix.tracks.filter((t) => t.solo), used = new Set(X.mix.clips.map((c) => c.track)), mute = X.mix.tracks.filter((t) => t.mute && used.has(t.id));
      const names = (l) => l.map((t) => t.name).join(" and ");
      if (lost) return `${plural(lost, "piece is", "pieces are")} missing audio and will be silent. Look for it in the list of songs.`;
      if (solo.length) return `Only ${names(solo)} will be in the file, because of the S button.`;
      if (mute.length) return `${names(mute)} ${mute.length > 1 ? "are" : "is"} muted and won't be in the file.`;
      return "";
    }

    /* ======================================================== track heads */
    const list = $("trackList");
    function renderHeads() {
      const L = lanes(), ids = X.mix.tracks.map((t) => t.id).join(), solo = X.mix.tracks.some((t) => t.solo);
      list.style.setProperty("--lane", L.h + "px");
      list.classList.toggle("low", L.h < 58);
      if (list.dataset.ids !== ids) {
        list.dataset.ids = ids;
        list.textContent = "";
        for (const t of X.mix.tracks) {
          const d = document.createElement("div");
          d.className = "thead"; d.dataset.id = t.id;
          d.innerHTML = `<input class="tname" spellcheck="false" aria-label="Track name"><span class="tbtns"><button class="ms" data-act="mute" title="Mute: leave this track out">M</button>` +
            `<button class="ms" data-act="solo" title="Solo: hear only this track">S</button><button class="ms del" data-act="del" title="Remove this track and what's on it">${svg("x")}</button></span>` +
            `<input class="tvol" type="range" min="-24" max="12" step="0.5" aria-label="Track volume">`;
          list.append(d);
        }
      }
      X.mix.tracks.forEach((t, i) => {
        const d = list.children[i], q = (s) => d.querySelector(s);
        d.classList.toggle("on", t.id === X.track);
        d.classList.toggle("off", t.mute || (solo && !t.solo));
        if (document.activeElement !== q(".tname")) q(".tname").value = t.name;
        q('[data-act="mute"]').classList.toggle("on", !!t.mute);
        q('[data-act="solo"]').classList.toggle("on", !!t.solo);
        q('[data-act="del"]').disabled = X.mix.tracks.length < 2;
        q(".tvol").value = t.gain || 0;
        q(".tvol").title = `Track volume: ${t.gain > 0 ? "+" : t.gain < 0 ? "−" : ""}${Math.abs(t.gain || 0)} dB. Double-click to put it back to 0`;
      });
      if (list.scrollTop !== X.scroll) list.scrollTop = X.scroll;
    }
    const rows = () => { if (list.dataset.ids !== X.mix.tracks.map((t) => t.id).join()) renderHeads(); };
    const trackOf = (e) => { const d = e.target.closest(".thead"); return d ? X.mix.tracks.find((t) => t.id === +d.dataset.id) : null; };
    let volBefore = null;
    list.addEventListener("scroll", () => { if (list.scrollTop !== X.scroll) { X.scroll = list.scrollTop; A.redraw(); } });
    list.addEventListener("click", (e) => {
      const t = trackOf(e), b = e.target.closest("button");
      if (!t) return;
      if (b) {
        const act = b.dataset.act;
        if (act === "del") {
          const n = M.on(X.mix, t.id).length;
          edit(() => { X.mix.clips = X.mix.clips.filter((c) => c.track !== t.id); X.mix.tracks = X.mix.tracks.filter((x) => x !== t); });
          status(`Removed ${t.name}${n ? ` with ${plural(n, "piece", "pieces")}` : ""}. Ctrl+Z brings it back.`);
        } else { edit(() => { t[act] = !t[act]; }); const n = notes(); status(n || (act === "mute" ? `${t.name} plays again.` : "Every track plays again.")); }
        return;
      }
      if (X.track !== t.id) { X.track = t.id; refresh(); }
    });
    list.addEventListener("input", (e) => {
      const t = trackOf(e);
      if (!t || !e.target.matches(".tvol")) return;
      if (!volBefore) volBefore = snapshot();
      t.gain = +e.target.value;
      status(`${t.name}: ${t.gain > 0 ? "+" : t.gain < 0 ? "−" : ""}${Math.abs(t.gain)} dB`);
      A.redraw();
      A.playAgain();
    });
    list.addEventListener("change", (e) => {
      const t = trackOf(e);
      if (!t) return;
      if (e.target.matches(".tvol")) { const b = volBefore; volBefore = null; if (b) commit(b); }
      else if (e.target.matches(".tname")) { const v = e.target.value.trim(); if (v && v !== t.name) edit(() => { t.name = v; t.keep = true; }); else e.target.value = t.name; }
    });
    list.addEventListener("dblclick", (e) => { const t = trackOf(e); if (t && e.target.matches(".tvol") && t.gain) edit(() => { t.gain = 0; }); });
    list.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === "Escape") && e.target.matches(".tname")) { if (e.key === "Escape") e.target.value = trackOf(e).name; e.target.blur(); } });
    $("mixAddTrack").onclick = () => { edit(() => { const t = M.addTrack(X.mix); t.keep = true; X.track = t.id; }); list.scrollTop = 1e6; status("Added a track. Drag a piece onto it to layer it over the others."); };

    /* =================================================== the list of songs */
    const bin = $("binBody");
    function renderBin() {
      $("binCount").textContent = X.mix.bin.length || "";
      $("binEmpty").hidden = isOpen();
      if (bin.contains(document.activeElement) && document.activeElement.matches("input")) return; // someone's typing a name
      const C = A.colours();
      bin.textContent = "";
      for (const it of X.mix.bin) {
        const r = X.recs.get(it.rec), lost = !r || r.missing, bpm = lost ? 0 : tempo(r, it.a, it.b), uses = X.mix.clips.filter((c) => c.item === it.id).length, tr = document.createElement("tr");
        tr.dataset.id = it.id;
        tr.classList.toggle("active", X.mix.clips.some((c) => c.item === it.id && X.sel.has(c.id)));
        tr.innerHTML = `<td class="c-grip"><span class="grip" title="Drag it onto a track">⠿</span></td><td class="c-title"><span class="sw" style="background:${C.pal[it.col % 8]}"></span><input class="tx" spellcheck="false" aria-label="Song name"></td>` +
          (lost ? `<td class="c-find" colspan="2"><button class="linkbtn" data-act="find">${r && r.kind === "youtube" ? "Download again" : "Find the file…"}</button></td>`
            : `<td class="c-bpm">${bpm == null ? "…" : bpm ? Math.round(bpm) : "—"}</td><td class="c-len">${fmtShort(it.parts ? it.parts.reduce((s, p) => s + p.b - p.a, 0) : it.b - it.a)}</td>`) +
          `<td class="c-act"><button class="linkbtn" data-act="append" title="Preview and append a section" ${lost ? "disabled" : ""}>Excerpt</button><button class="mini" data-act="place" title="Put it on the timeline at the playhead" ${lost ? "disabled" : ""}>${svg("plus")}</button><button class="mini del" data-act="del" title="Take this song out of the mix">${svg("trash")}</button></td>`;
        tr.querySelector(".tx").value = it.name;
        tr.title = uses ? `On the timeline ${uses === 1 ? "once" : uses + " times"}` : "Not on the timeline yet";
        const b = tr.querySelector(".c-bpm");
        if (b) b.title = bpm == null ? "Listening for the beat…" : bpm ? `${bpm.toFixed(1)} beats a minute` : "No steady beat found";
        bin.append(tr);
      }
    }
    const rowItem = (e) => { const tr = e.target.closest("tr"); return tr ? X.mix.bin.find((i) => i.id === +tr.dataset.id) : null; };
    bin.addEventListener("click", (e) => {
      const it = rowItem(e), b = e.target.closest("button");
      if (!it) return;
      if (!b) { const cs = X.mix.clips.filter((c) => c.item === it.id); if (cs.length && !e.target.matches("input")) { select(cs.map((c) => c.id)); X.mark = null; A.reveal(cs[0].at, M.endOf(cs[0])); refresh(); } return; }
      const act = b.dataset.act;
      if (act === "append") { openRoutine("", { append: it.id }); return; }
      if (act === "place") {
        const first = !has(), t = first ? 0 : S.playhead, ids = [];
        edit(() => { const ps = place(it, t, X.track && trackNo(X.track) >= 0 ? X.track : X.mix.tracks[0].id); ids.push(...ps.map((c) => c.id)); select(ids); X.track = ps[0].track; });
        if (first) fit(); else A.reveal(t, t + 1);
        tellMove(ids, new Map());
      } else if (act === "del") {
        const n = X.mix.clips.filter((c) => c.item === it.id).length;
        edit(() => { M.remove(X.mix, X.mix.clips.filter((c) => c.item === it.id).map((c) => c.id), X.close); X.mix.bin = X.mix.bin.filter((i) => i !== it); });
        status(`Took “${it.name}” out of the mix${n ? ` with ${plural(n, "piece", "pieces")}` : ""}. Ctrl+Z brings it back.`);
      } else if (act === "find") {
        const r = X.recs.get(it.rec);
        if (!r) return;
        if (r.kind === "youtube") A.fetchUrl(r.url, r.id); else { status(`Choose the original file, ${r.name}.`); pickFiles({ lost: r.id }); }
      }
    });
    bin.addEventListener("change", (e) => { const it = rowItem(e), v = e.target.value.trim(); if (it && e.target.matches(".tx")) { if (v && v !== it.name) edit(() => { it.name = v; }); else e.target.value = it.name; } });
    bin.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === "Escape") && e.target.matches(".tx")) { if (e.key === "Escape") e.target.value = rowItem(e).name; e.target.blur(); renderBin(); } });
    // drag a song from the list onto a track
    bin.addEventListener("pointerdown", (e) => {
      const it = rowItem(e);
      if (!it || e.button !== 0 || !ready(it.rec) || !e.target.closest(".grip, .sw, .c-len, .c-bpm")) return;
      e.preventDefault();
      const { x, y } = spot(e);
      drag = { kind: "place", item: it.id, before: snapshot(), sel: [...X.sel], x0: x, y0: y, t: 0, moved: false, ids: null, last: { x, y, alt: false } };
      const mv = (ev) => { if (!drag) return; drag.last = { ...spot(ev), alt: ev.altKey }; step(); if (drag.ids) nudgeView(); };
      const end = (ev) => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); up(ev); };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
    });

    /* =============================================== the bar above, and the rest */
    const title = () => (A.mixTags().album || "").trim();
    function renderBar() {
      const n = X.mix.bin.length, used = new Set(X.mix.clips.map((c) => c.track)).size;
      $("mixName").textContent = isOpen() ? title() || "Untitled mix" : "Edit & mix";
      $("mixSub").textContent = !isOpen() ? "Layer songs, blend them into each other, and change the volume anywhere"
        : `${plural(n, "song", "songs")} · ` + (used ? `${plural(used, "track", "tracks")} · ${fmtShort(length())} long` : "nothing on the timeline yet");
      $("mixNew").disabled = !isOpen();
      $("mixSnap").checked = X.snap;
      $("mixClose").checked = X.close;
      $("mixSoft").value = String(X.mix.soft);
      $("mixSoft").disabled = !isOpen();
      forms.clock();
    }
    function changed() { // app.js calls this after every change
      const T = X.mix.tracks;
      // empty tracks that came along with a drag go again
      while (T.length > 2 && !M.on(X.mix, T[T.length - 1].id).length && !T[T.length - 1].keep && !T[T.length - 1].mute && !T[T.length - 1].solo && !T[T.length - 1].gain) T.pop();
      X.sel = new Set([...X.sel].filter((id) => M.get(X.mix, id)));
      if (X.track != null && trackNo(X.track) < 0) X.track = null;
      if (X.mark && trackNo(X.mark.track) < 0) X.mark = null;
      renderWelcome(); renderHeads(); renderBin(); renderBar();
      wantBeats();
      saveSoon();
    }
    // o: { where: { t, track }, lost: the missing recording this is meant to be }
    let pick = {};
    function pickFiles(o) { pick = o || {}; $("mixInput").multiple = !pick.lost; $("mixInput").click(); }
    $("mixInput").onchange = (e) => { const f = [...e.target.files], o = pick; e.target.value = ""; pick = {}; addFiles(f, o); };
    $("mixAddFiles").onclick = $("mixAdd").onclick = () => pickFiles();
    $("mixLibraryFiles").onclick = $("mixLibrary").onclick = () => pickFiles({ library: true });
    const forms = root.TBFormView(A, { X, edit, snapshot, job, need, outputLength, read, ready, takeIn, addItem, arrived, select });
    const openRoutine = root.TBRoutine(A, {
      X, nameOf, itemOf, ready, snapshot, job, place, hears, outputLength,
      apply(mix, clip) {
        edit(() => {
          X.mix = mix; X.mark = null; X.join = null; X.track = clip.track; select([clip.id]);
        });
        fit(); A.seek(clip.at);
        status("Routine ready. Export mix saves one file. Ctrl+Z undoes the arrangement.");
      },
    });
    $("mixMergeFiles").onclick = $("wMerge").onclick = () => pickFiles({ arrange: true });
    $("mixArrange").onclick = () => openRoutine();
    const config=$("mixOptions");
    config.onclick=()=>config.setAttribute("aria-expanded",config.getAttribute("aria-expanded")!=="true");
    document.addEventListener("pointerdown",e=>{
      if(e.target!==config && !$("mixSettings").contains(e.target))config.setAttribute("aria-expanded",false);
    });
    document.addEventListener("keydown",e=>{
      if(e.key==="Escape" && config.getAttribute("aria-expanded")==="true"){
        config.setAttribute("aria-expanded",false); config.focus();
      }
    });
    $("mixNew").addEventListener("click",()=>config.setAttribute("aria-expanded",false));
    $("flowLibrary").onclick = () => isOpen() ? forms.open("formMap") : pickFiles({library:true});
    $("flowCut").onclick = () => openRoutine("",{cut:true,focus:true});
    $("flowArrange").onclick = () => openRoutine("",{cut:true,arrange:true,selected:X.sel.size>1 && new Set(picked().map(c=>c.track)).size>1});
    $("mixDemo").onclick = demoMix;
    $("mixUse").onclick = () => A.sendToMix();
    $("mixSnap").onchange = () => { X.snap = A.PREFS.mixSnap = $("mixSnap").checked; A.savePrefs(); status(X.snap ? "Pieces click onto beats, other pieces and the playhead. Hold Alt to place one freely." : "Pieces go exactly where you put them."); };
    $("mixClose").onchange = () => { X.close = A.PREFS.mixClose = $("mixClose").checked; A.savePrefs(); status(X.close ? "When you delete or shorten something, the pieces joined to it move up. Pasting makes room." : "Everything else stays where it is when you delete, shorten or paste."); };
    $("mixSoft").onchange = () => { edit(() => { X.mix.soft = +$("mixSoft").value; }); status(X.mix.soft ? `Layers now rise and sink away over ${X.mix.soft} s, unless a piece has its own fade.` : "Layers start and stop at full volume, unless a piece has its own fade."); };
    $("btnSmooth").onclick = smoother;
    $("btnSilence").onclick = toggleSilence;
    $("mixNew").onclick = async () => { await save(); reset(); A.changed(); A.refreshRecent(); status("Started a new mix. The last one is in History."); };
    function reset() {
      A.stopPlay();
      X.videos.clear();
      A.unbusy();
      X.fromSnapshot = null;
      Object.assign(X, { mix: blank(), recs: new Map(), sel: new Set(), track: null, mark: null, board: null, guide: null, scroll: 0, id: null, created: 0, exported: 0, join: null, epoch: X.epoch + 1 });
      likes.clear();
      A.fresh();
    }

    /* =============================================================== keys */
    // true when the key was meant for the mix
    function key(e, ctrl) {
      const k = e.key.toLowerCase();
      if (e.key === "Alt" && drag) { e.preventDefault(); return true; }
      if (e.key === "Escape") {
        if (!menu.hidden) closeMenu();
        else if (drag) cancelDrag();
        else if (P.plan) A.stopPlay();
        else { X.mark = null; select([]); refresh(); }
        return true;
      }
      if (!isOpen() || drag) return false;
      const run = (fn) => { e.preventDefault(); fn(); return true; };
      if (ctrl && !e.altKey && !e.shiftKey) {
        if (k === "x") return run(cut);
        if (k === "c") return run(copy);
        if (k === "v") return run(paste);
        if (k === "d") return run(duplicate);
        if (k === "a") return run(selectAll);
        return false;
      }
      if (ctrl || e.altKey) return false;
      switch (e.key) {
        case "s": case "S": return run(splitHere);
        case "j": case "J": return run(smoother);
        case "k": case "K": return run(forms.drop);
        case "[": return run(() => trimHere("a"));
        case "]": return run(() => trimHere("b"));
        case "Delete": case "Backspace": return run(del);
        case ",": return run(() => shiftBy(-0.01));
        case ".": return run(() => shiftBy(0.01));
        case "<": return run(() => shiftBy(-0.1));
        case ">": return run(() => shiftBy(0.1));
        case "Enter": { const c = picked().sort((p, q) => p.at - q.at)[0]; return run(() => { if (X.mark) playMark(); else A.playJob(job, { at: c ? c.at : 0 }); }); }
        case "ArrowUp": case "ArrowDown": return run(() => {
          const l = X.mix.clips.slice().sort((p, q) => p.at - q.at || trackNo(p.track) - trackNo(q.track)), i = l.findIndex((c) => X.sel.has(c.id));
          if (!l.length) return;
          const c = l[clamp(i < 0 ? 0 : i + (e.key === "ArrowUp" ? -1 : 1), 0, l.length - 1)];
          select([c.id]); X.mark = null; X.track = c.track;
          A.reveal(c.at, M.endOf(c));
          if (!P.plan) A.seek(c.at);
          refresh();
        });
        case "z": case "Z": return run(zoomSel);
        case "m": case "M": return true; // merging songs belongs to another tab
        default: return false;
      }
    }
    function zoomSel() {
      const cs = picked();
      if (X.mark) A.zoomTo(X.mark.t0, X.mark.t1); else if (cs.length) A.zoomTo(Math.min(...cs.map((c) => c.at)), Math.max(...cs.map(M.endOf)));
    }

    /* ============================================================ History */
    function record() {
      const used = new Set([...X.mix.bin, ...X.mix.clips].map((i) => i.rec));
      return { id: X.id, kind: "mix", mode: "mix", title: title() || "Untitled mix", duration: length(), state: { mix: X.mix }, recs: [...X.recs.values()].filter((r) => used.has(r.id)).map(info),
        videoAid:X.videos.get(X.mix.video?.ref)?.aid || null,
        tags: A.mixTags(), songCount: X.mix.bin.length, created: X.created, updated: Date.now(), exported: X.exported, audio: null, fromSnapshot:X.fromSnapshot };
    }
    let saveTimer = 0;
    function saveSoon() {
      if (!X.id || !isOpen()) return;
      A.savingSoon("mix", X.id);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 700);
    }
    async function save() {
      clearTimeout(saveTimer);
      if (drag?.before) { saveSoon(); return; }
      if (!X.id || !isOpen()) return;
      return A.writeHistory("mix", record());
    }
    async function saveVersion(name) {
      await keeping;
      if (!isOpen() || drag) throw Error("Finish editing the mix first.");
      const version = structuredClone(record());
      for (const r of version.recs) {
        if (r.kind !== "demo" && (!r.aid || !await H.getAudio(r.aid)))
          throw Error("History hasn't kept the audio for “" + r.title + "”. Restore it or use Save project.");
      }
      await H.put({...version, id:H.newId(), snapshot:name, created:Date.now(), updated:Date.now(), exported:0});
    }
    async function savePortable(includeVideo = false) {
      if (!isOpen() || drag || !$("busy").hidden) return;
      A.busy("Saving project","Collecting the original recordings…");
      try {
        const project = structuredClone(record()), sources = X.recs;
        const video=includeVideo ? X.videos.get(project.state.mix.video?.ref)?.blob : null;
        if(includeVideo && !video) throw Error("Relink the rehearsal video first.");
        const file = await root.TBProject.pack(project, r => sources.get(r.id)?.blob || (r.aid && H.getAudio(r.aid)),video);
        const name = A.safeName(project.title,"My mix") + ".trimbench";
        A.download(file,name);
        status("Project download started for “" + name + "”. Open it from History on another computer.");
      } catch (e) { status("Couldn't save the project. " + e.message,"warn"); }
      finally { A.unbusy(); }
    }
    async function decodeSource(q) {
      if (q.kind === "demo") {
        await A.sleep(20);
        const d = TD.generate();
        return {chans:d.channels, sampleRate:d.sampleRate, numberOfChannels:2, length:d.length, duration:d.length/d.sampleRate};
      }
      if (!q.blob) throw Error("Audio unavailable");
      return A.loadAudio(q.blob, q.title, PIECEWISE);
    }
    async function canReplace() {
      await keeping;
      if (!isOpen()) return true;
      if (X.id && await save()) return true;
      return confirm("The open mix couldn't be saved to History. Continue and discard its unsaved changes?");
    }
    async function openPortable(file) {
      if (drag || !$("busy").hidden) return;
      const epoch = X.epoch, before = snapshot(), next = new Map();
      A.busy("Opening project",file.name);
      try {
        const {mix,tags,recs,video} = await root.TBProject.unpack(file);
        // Stage audio outside X. Even a bad last recording leaves the open mix intact.
        let seconds = 0;
        for (const [k,r] of recs.entries()) {
          A.busy("Reading " + r.title, (k+1) + " of " + recs.length);
          const q = stub(r);
          q.blob = r.blob;
          const buf = await decodeSource(q);
          if (Math.abs(buf.duration-r.dur) > .05) throw Error("The length of “" + r.title + "” doesn't match this project.");
          if (!buf.long && q.kind !== "demo") seconds += buf.duration;
          if (seconds > ROOM) throw Error("These recordings exceed the mix's memory limit.");
          await fill(q,buf);
          next.set(q.id,q);
        }
        const checkCurrent = () => {
          if (epoch !== X.epoch || before !== snapshot()) throw Error("The open mix changed. Try opening the project again.");
        };
        checkCurrent();
        if (!await canReplace()) return;
        checkCurrent();
        A.setMode("mix",true);
        reset();
        Object.assign(X,{id:H.newId(), created:Date.now(), mix, recs:next});
        if(mix.video) mix.video.ref=H.newId();
        const asset=video && {blob:video,aid:null};
        if(asset) X.videos.set(mix.video.ref,asset);
        A.busy("Saving a working copy","Keeping the project in local History…");
        A.setTags(tags); A.changed(); fit();
        const id = X.id;
        // An unrelated recording can have the same filename, size and duration.
        // Keep imported bytes under new keys, independent of other projects.
        keeping = (async () => {
          if(asset && video.size<=A.AUDIO_MAX){
            try{const aid=H.newId();await H.putAudio(aid,video);asset.aid=aid;}catch{}
          }
          for (const q of next.values()) await keep(q,true);
          if (X.id !== id) return;
          const saved = await save();
          const complete = saved && (!asset || asset.aid) && [...next.values()].every(r => r.aid || r.kind==="demo");
          if (X.id === id) status(complete ? "Opened “" + file.name + "” as a new mix." :
            "Opened the project. History couldn't keep every source. Keep your .trimbench file.", complete ? "" : "warn");
          await A.prune(); await A.refreshRecent();
        })().catch(() => status("Opened the project. Keep the file because History is unavailable.","warn"));
        await keeping;
      } catch (e) { status("Couldn't open the project. " + e.message,"warn"); }
      finally { A.unbusy(); }
    }
    async function openSaved(rec) {
      if (!await canReplace()) return;
      A.setMode("mix", true);
      reset();
      const me = X.epoch, mix = (rec.state && rec.state.mix) || blank(), lost = [];
      if(mix.video && rec.videoAid){
        const blob=await H.getAudio(rec.videoAid).catch(()=>null);
        if(X.epoch!==me)return;
        if(blob)X.videos.set(mix.video.ref,{blob,aid:rec.videoAid});
      }
      for (const [k, r] of (rec.recs || []).entries()) {
        const q = stub(r);
        X.recs.set(q.id, q);
        A.busy("Opening " + rec.title, rec.recs.length > 1 ? `${r.title} (${k + 1} of ${rec.recs.length})` : r.title);
        try {
          q.blob = (r.aid && await H.getAudio(r.aid)) || null;
          await fill(q, await decodeSource(q));
        } catch (e) { if (!q.blob) q.aid = null; lost.push(r.title); }
        if (X.epoch !== me) return;
      }
      A.unbusy();
      A.setMode("mix", true);
      const copy = rec.snapshot;
      Object.assign(X, { mix, id: copy ? H.newId() : rec.id, created: copy ? Date.now() : rec.created || Date.now(),
        exported: copy ? 0 : rec.exported || 0, fromSnapshot: copy || rec.fromSnapshot || null });
      A.setTags(rec.tags);
      A.changed();
      fit();
      const saved = await save();
      if (copy && saved) A.prune().catch(() => {});
      A.refreshRecent();
      if (lost.length) status(`Reopened "${rec.title}", but the audio of ${lost.length === 1 ? `"${lost[0]}"` : plural(lost.length, "recording", "recordings")} wasn't kept. Use the button next to it in the list to get it back.`, "warn");
      else if (copy && saved) status("Opened a working copy of “" + copy + "”.");
      else if (saved) status(`Reopened "${rec.title}" as you left it.`);
    }

    return {
      X, PIECEWISE, isOpen, has, length, outputLength, overTime: forms.overTime, span, title, snapshot, restore, changed, resized: renderHeads, renderBin, renderBar,
      draw, overlay, drawOverview, fit, zoomSel, down, move, up, leave, dblclick, wheel, contextmenu, key, dragging: () => !!drag,
      addFiles, addAudio, receive, demoMix, pickFiles, splitHere, trimHere, smoother, syncSilence,
      // where something dropped from outside the window should go
      dropAt(e) { const { x, y } = spot(e), h = isOpen() && x >= 0 && y >= 0 ? hit(x, y) : null; return h && h.track ? { t: Math.max(0, timeAt(x)), track: h.track.id } : null; },
      targets: picked, nameOf, recOf: (c) => X.recs.get(c.rec), hearing, setSound, applyToAll, setMatch: (on) => edit(() => { X.mix.match = on; }), fadeHint,
      job, need, hearings, wantsMeasuring, notes, save, saveSoon, openSaved, saveVersion, savePortable, openPortable,
      async setExported(id) { // another mix may have been opened since
        if (id === X.id) { X.exported = Date.now(); return save(); }
        const p = id && await H.get(id);
        if (p) await H.put({ ...p, exported: Date.now() });
      },
      aids: () => [...X.recs.values(),...X.videos.values()].map((r) => r.aid).filter(Boolean),
      // History let go of this mix (or, without an id, of everything). It stays open, and is kept again once something is added.
      forget(id) { if (id && id !== X.id) return; X.id = null; for (const r of [...X.recs.values(),...X.videos.values()]) r.aid = null; },
    };
  };
})(typeof self !== "undefined" ? self : globalThis);
