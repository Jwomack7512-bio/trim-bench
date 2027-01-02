/* Trim Bench — the mix: pieces of recordings on tracks. What can be done with them, how they blend into each other, what
   things snap to, which joins sound smoothest, and what the sound engine has to play.
   No page code in here, so the tests can run it in Node.

   mix:   { tracks: [track], clips: [piece], soft, match, n }
          soft   seconds a layer takes to rise and to sink away; match: bring every piece to the same loudness
          n      the last id given out
   track: { id, name, gain (dB), mute, solo }
   piece: { id, track, rec, a, b, at, of, fx?, line?, silences? }
          rec    which recording; a, b: from where to where in it, in seconds; at: where it starts in the mix
          of     { a, b } the stretch it was taken from. Loudness and noise are judged on that, so cutting a piece up
                 never changes how it sounds
          fx     sound settings, the same as for a song or a section
          silences   muted intervals { a, b } in the recording, independent of fades and volume points
          line   volume points { t, v }: t in the recording, so they stay with the music (v: see lineAt in dsp.js).
                 Points outside a..b still count for the slope up to the edge. */
(function (root, factory) {
  "use strict";
  const node = typeof module === "object" && module.exports, api = factory(node ? require("./dsp.js") : root.TBDsp);
  if (node) module.exports = api; else root.TBMix = api;
})(typeof self !== "undefined" ? self : globalThis, function (D) {
  "use strict";
  const SR = 48000;     // every mix plays and saves at this rate, in stereo
  const SHORT = 0.05;   // the shortest piece, in seconds
  const TOUCH = 0.002;  // pieces this close together are joined
  const JOIN = 0.02;    // and blend into each other over this long
  const ON_BEAT = 0.2;  // a split lands on a beat this near
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  /* -------------------------------------------------------- the basics */
  const speedOf = (c) => (c.fx && c.fx.speed) || 1;
  const lenOf = (c) => (c.b - c.a) / speedOf(c);
  const endOf = (c) => c.at + lenOf(c);
  const toMix = (c, t) => c.at + (t - c.a) / speedOf(c); // a time in the recording -> in the mix
  const toRec = (c, t) => c.a + (t - c.at) * speedOf(c); // and back
  const get = (mix, id) => mix.clips.find((c) => c.id === id) || null;
  const on = (mix, track) => mix.clips.filter((c) => c.track === track).sort((p, q) => p.at - q.at || endOf(p) - endOf(q));
  const lengthOf = (mix) => mix.clips.reduce((m, c) => Math.max(m, endOf(c)), 0);
  const copy = (x) => (x ? JSON.parse(JSON.stringify(x)) : x);
  // the tracks that can be heard: with a solo anywhere, only those
  function audible(mix) {
    const solo = mix.tracks.some((t) => t.solo);
    return new Set(mix.tracks.filter((t) => !t.mute && (!solo || t.solo)).map((t) => t.id));
  }
  function addTrack(mix, name) {
    let k = mix.tracks.length + 1;
    while (mix.tracks.some((t) => t.name === "Track " + k)) k++;
    const t = { id: ++mix.n, name: name || "Track " + k, gain: 0, mute: false, solo: false };
    mix.tracks.push(t);
    return t;
  }
  function create() {
    const mix = { tracks: [], clips: [], soft: 3, match: false, n: 0 };
    addTrack(mix); addTrack(mix);
    return mix;
  }
  // a new piece; the rest of its settings come from `c`
  function put(mix, c) {
    const p = { ...copy(c), id: ++mix.n };
    if (!p.of) p.of = { a: p.a, b: p.b };
    for (const k of ["fx", "line"]) if (!p[k]) delete p[k];
    mix.clips.push(p);
    return p;
  }

  /* ------------------------------------------------------- what fits where */
  // Neighbours on a track may overlap, to blend. How much p and q can: up to half of either, and never so much that a
  // piece blends with both its neighbours at once. list: the track's pieces in order, p right before q.
  function most(list, p, q) {
    const i = list.indexOf(p), j = list.indexOf(q), before = list[i - 1], after = list[j + 1];
    const a = lenOf(p) - (before ? Math.max(0, endOf(before) - p.at) : 0), b = lenOf(q) - (after ? Math.max(0, endOf(q) - after.at) : 0);
    return Math.max(0, Math.min(lenOf(p) / 2, lenOf(q) / 2, a, b));
  }
  // Is there room for a piece here? apart: without touching on any other's time
  function fits(mix, track, at, len, skip = [], apart = false) {
    if (at < 0) return false;
    const me = { at, a: 0, b: len }, end = at + len, list = on(mix, track).filter((c) => !skip.includes(c.id));
    const over = list.filter((c) => Math.min(endOf(c), end) - Math.max(c.at, at) > TOUCH);
    if (!over.length) return true;
    if (apart || over.length > 2 || over.some((c) => (c.at < at) !== (endOf(c) < end) || c.at === at)) return false;
    const all = list.concat(me).sort((p, q) => p.at - q.at), k = all.indexOf(me);
    return over.every((c) => (c === all[k - 1] ? endOf(c) - at <= most(all, c, me) + 1e-6 : c === all[k + 1] && end - c.at <= most(all, me, c) + 1e-6));
  }
  // Do the pieces of a track, in order, blend no more than they can?
  const tidy = (list) => list.every((c, i) => {
    const p = list[i - 1], q = list[i - 2], over = p ? endOf(p) - c.at : 0;
    return (over <= TOUCH || over <= most(list, p, c) + 1e-6) && (!q || endOf(q) - c.at <= TOUCH);
  });
  // the track itself if there's room, or else the nearest one that's free there, or else a new one
  function roomOn(mix, track, at, len, skip) {
    const k = Math.max(0, mix.tracks.findIndex((t) => t.id === track)), n = mix.tracks.length;
    const order = [k, ...Array.from({ length: n }, (_, i) => k + 1 + i), ...Array.from({ length: n }, (_, i) => k - 1 - i)].filter((i) => i >= 0 && i < n);
    const i = order.find((j) => fits(mix, mix.tracks[j].id, at, len, skip, j !== k));
    return i == null ? addTrack(mix).id : mix.tracks[i].id;
  }
  // Piece `from` and the ones joined to it move by d seconds. Whatever comes after a gap was put there on purpose, so it
  // stays where it is, and only makes way if it would be run over.
  function shift(mix, track, from, d, list = on(mix, track)) {
    let end = null;
    for (const c of list.slice(Math.max(0, list.indexOf(from)))) {
      const gap = end == null ? 0 : c.at - end;
      if (gap > TOUCH) d = Math.max(0, d - gap);
      if (Math.abs(d) < 1e-9) return;
      end = endOf(c);
      c.at = Math.max(0, c.at + d);
    }
  }

  /* -------------------------------------------------------------- cutting */
  // Cut a piece in two at a time in the mix. Nothing changes in how it sounds. Returns the second half, or null.
  function split(mix, id, t) {
    const c = get(mix, id);
    if (!c || t < c.at + SHORT || t > endOf(c) - SHORT) return null;
    // not where it blends with a neighbour
    if (on(mix, c.track).some((o) => o !== c && o.at < t + TOUCH && endOf(o) > t - TOUCH)) return null;
    const cut = toRec(c, t), d = put(mix, { ...c, a: cut, at: t });
    c.b = cut;
    d.at = endOf(c);
    for (const cue of mix.cues || []) if (cue.clip === id && cue.point >= cut) cue.clip = d.id;
    if (c.fx) { delete c.fx.fo; if (!Object.keys(c.fx).length) delete c.fx; }
    if (d.fx) { delete d.fx.fi; if (!Object.keys(d.fx).length) delete d.fx; }
    return d;
  }
  // Makes sure no piece on a track runs across time t. Where two blend there, each keeps its own side.
  function cleave(mix, track, t) {
    const list = on(mix, track), c = list.find((x) => x.at < t - TOUCH && endOf(x) > t + TOUCH);
    if (!c) return;
    const head = (p, to) => { p.b = toRec(p, to); }, tail = (p, from) => { const a = toRec(p, from); p.a = a; p.at = from; };
    const k = list.indexOf(c), p = list[k - 1], q = list[k + 1];
    if (q && q.at < t + TOUCH) { head(c, t); tail(q, Math.max(t, q.at)); }
    else if (p && endOf(p) > t - TOUCH) { head(p, Math.min(t, endOf(p))); tail(c, t); }
    else if (t < c.at + SHORT) tail(c, t); // too little on one side to keep
    else if (t > endOf(c) - SHORT) head(c, t);
    else split(mix, c.id, t);
  }
  const within = (mix, track, t0, t1) => on(mix, track).filter((c) => c.at >= t0 - TOUCH && endOf(c) <= t1 + TOUCH);

  // Pieces to paste later: { len, clips }, with `row` counting tracks from the first and `at` from the start.
  function board(mix, clips) {
    if (!clips.length) return null;
    const rows = clips.map((c) => mix.tracks.findIndex((t) => t.id === c.track)), r0 = Math.min(...rows), t0 = Math.min(...clips.map((c) => c.at));
    return { len: Math.max(...clips.map(endOf)) - t0, clips: clips.map((c, i) => ({ ...copy(c), row: rows[i] - r0, at: c.at - t0 })) };
  }
  function copyStretch(mix, track, t0, t1) {
    const m = copy(mix);
    cleave(m, track, t0); cleave(m, track, t1);
    const b = board(m, within(m, track, t0, t1));
    // silence before the first piece belongs to the stretch too
    if (b) { const d = Math.min(...within(m, track, t0, t1).map((c) => c.at)) - t0; for (const c of b.clips) c.at += d; b.len = t1 - t0; }
    return b;
  }
  // Take a stretch out of one track. close: what was joined to its end moves up, and so does what comes after a stretch
  // that was empty.
  function cutStretch(mix, track, t0, t1, close) {
    const b = copyStretch(mix, track, t0, t1);
    cleave(mix, track, t0); cleave(mix, track, t1);
    const gone = within(mix, track, t0, t1);
    mix.clips = mix.clips.filter((c) => !gone.includes(c));
    const next = close && on(mix, track).find((c) => c.at >= t1 - TOUCH);
    if (next && (!gone.length || next.at <= t1 + TOUCH)) shift(mix, track, next, t0 - t1);
    return b;
  }
  // Take whole pieces out. close: a piece joined to the end of one moves up into its place.
  function remove(mix, ids, close) {
    for (const id of ids) {
      const c = get(mix, id);
      if (!c) continue;
      const list = on(mix, c.track), k = list.indexOf(c), p = list[k - 1], q = list[k + 1];
      mix.clips.splice(mix.clips.indexOf(c), 1);
      if (!close || !q || q.at > endOf(c) + TOUCH) continue;
      let to = q.at - lenOf(c);
      // if it blended with its neighbours, they now blend with each other
      if (p) to = Math.max(to, endOf(p) - Math.min(Math.max(0, endOf(p) - c.at, endOf(c) - q.at), most(on(mix, c.track), p, q)));
      shift(mix, c.track, q, Math.max(0, to) - q.at);
    }
  }
  // Put copied pieces at time t. makeRoom: what's there moves over instead of the copies going to another track.
  function paste(mix, b, t, track, makeRoom) {
    const first = Math.max(0, mix.tracks.findIndex((x) => x.id === track)), oneRow = b.clips.every((c) => c.row === 0), added = [];
    t = Math.max(0, t);
    if (makeRoom && oneRow) {
      const id = mix.tracks[first].id;
      cleave(mix, id, t);
      const next = on(mix, id).find((c) => c.at >= t - TOUCH);
      if (next) shift(mix, id, next, Math.max(0, b.len - (next.at - t)));
    }
    for (const { row, ...c } of b.clips) {
      while (mix.tracks.length <= first + row) addTrack(mix);
      const at = t + c.at, want = mix.tracks[first + row].id;
      added.push(put(mix, { ...c, at, track: makeRoom && oneRow ? want : roomOn(mix, want, at, lenOf(c), []) }));
    }
    return added;
  }

  /* --------------------------------------------------- moving and trimming */
  // Move pieces by d seconds and `rows` tracks, all together. Moving them below the last track makes a new one. If they
  // don't fit there, the nearest tracks where they do take them, or new ones. Returns how many rows they really moved.
  function move(mix, ids, d, rows) {
    const cs = [...new Set(ids)].map((id) => get(mix, id)).filter(Boolean);
    if (!cs.length) return 0;
    d = Math.max(d, -Math.min(...cs.map((c) => c.at)));
    const row = cs.map((c) => mix.tracks.findIndex((t) => t.id === c.track)), top = Math.min(...row), low = Math.max(...row), n = mix.tracks.length;
    rows = clamp(rows, -top, n - top);
    // two of them can end up on either side of a piece that's there already, so look at the whole track as well
    const all = (r, k) => on(mix, mix.tracks[k].id).filter((c) => !cs.includes(c)).concat(cs.filter((c, i) => row[i] + r === k).map((c) => ({ ...c, at: c.at + d }))).sort((p, q) => p.at - q.at);
    const ok = (r) => top + r >= 0 && (low + r < n || r === rows) && cs.every((c, i) => row[i] + r >= n || fits(mix, mix.tracks[row[i] + r].id, c.at + d, lenOf(c), ids, r !== rows))
      && (cs.length < 2 || [...new Set(row)].every((k) => k + r >= n || tidy(all(r, k + r))));
    let r = rows;
    for (let k = 1; !ok(r) && k <= 2 * n; k++) r = rows + (k % 2 ? (k + 1) / 2 : -k / 2);
    if (!ok(r)) r = n - top;
    while (mix.tracks.length <= low + r) addTrack(mix);
    cs.forEach((c, i) => { c.at += d; c.track = mix.tracks[row[i] + r].id; });
    return r;
  }
  // Move one end of a piece to a time in its recording. The other end stays where it is in the mix.
  function trim(mix, id, side, t, recLen) {
    const c = get(mix, id), k = speedOf(c), old = c.a;
    if (side === "a") {
      const lo = Math.max(0, c.a - c.at * k);
      c.a = clamp(t, lo, Math.max(lo, c.b - SHORT * k));
      c.at = Math.max(0, c.at + (c.a - old) / k);
    } else c.b = Math.min(recLen, Math.max(t, c.a + SHORT * k));
    return c;
  }
  // After a piece changed length: `was` is { at, end } from before. close: what was joined to it stays joined, before it
  // (or at the very start of the mix) and after it; otherwise only make room where they would overlap too much.
  function settle(mix, id, was, close) {
    const c = get(mix, id), others = on(mix, c.track).filter((o) => o !== c), next = others.find((o) => o.at > was.at), prev = others.filter((o) => o.at < was.at).pop();
    if (close && (prev ? endOf(prev) >= was.at - TOUCH : was.at <= TOUCH)) c.at = was.at; // a trimmed start moves back to where it was
    const list = others.slice(); // in the order they were in, wherever they are now
    list.splice(prev ? others.indexOf(prev) + 1 : 0, 0, c);
    if (prev) c.at = Math.max(c.at, endOf(prev) - Math.min(most(list.slice(0, list.indexOf(c) + 1), prev, c), lenOf(c) / 2));
    if (!next) return;
    shift(mix, c.track, next, Math.max(close && next.at <= was.end + TOUCH ? endOf(c) - was.end : 0, endOf(c) - most(list, c, next) - next.at), list);
  }

  // A highlight belongs to one track. Include both sides of a crossfade, but
  // never mute a gap or change a clip's position, length or automation.
  function markedAudio(mix, mark) {
    const spans = [];
    if (!mark) return spans;
    for (const c of mix.clips) {
      if (c.track !== mark.track) continue;
      const a = Math.max(c.a, toRec(c, mark.t0)), b = Math.min(c.b, toRec(c, mark.t1));
      if (b - a > 1e-8) spans.push({ c, a, b });
    }
    return spans;
  }
  function silenceAction(mix, mark) {
    const spans = markedAudio(mix, mark);
    if (!spans.length) return null;
    return spans.every(({ c, a, b }) => c.silences?.some((s) => s.a <= a + 1e-8 && s.b >= b - 1e-8)) ? "restore" : "silence";
  }
  function silenceStretch(mix, mark, restore = false) {
    for (let { c, a, b } of markedAudio(mix, mark)) {
      const spans = [];
      for (const s of c.silences || []) {
        if (s.b < a || s.a > b) spans.push(s);
        else if (restore) {
          if (s.a < a) spans.push({ a: s.a, b: a });
          if (s.b > b) spans.push({ a: b, b: s.b });
        } else {
          a = Math.min(a, s.a);
          b = Math.max(b, s.b);
        }
      }
      if (!restore) spans.push({ a, b });
      if (spans.length) c.silences = spans.sort((p, q) => p.a - q.a);
      else delete c.silences;
    }
  }

  /* -------------------------------------------------------- volume points */
  const seen = (c, p) => p.t >= c.a - 1e-6 && p.t <= c.b + 1e-6;
  // Add a point. The first one on a piece pins both ends down, so only what's in between changes. Returns its place.
  function addPoint(c, t, v) {
    if (!c.line || !c.line.length) c.line = [{ t: c.a, v: D.FLAT }, { t: c.b, v: D.FLAT }];
    const near = c.line.findIndex((p) => Math.abs(p.t - t) < 0.01);
    if (near >= 0) { c.line[near].v = clamp(v, 0, 1); return near; }
    c.line.push({ t, v: clamp(v, 0, 1) });
    c.line.sort((p, q) => p.t - q.t);
    return c.line.findIndex((p) => p.t === t);
  }
  function movePoint(c, i, t, v) { // a point can't pass its neighbours or leave the piece
    const p = c.line[i], lo = i ? c.line[i - 1].t + 0.01 : -Infinity, hi = i < c.line.length - 1 ? c.line[i + 1].t - 0.01 : Infinity;
    p.t = clamp(t, Math.max(c.a, lo), Math.min(c.b, hi)); p.v = clamp(v, 0, 1);
  }
  function dropPoint(c, i) {
    c.line.splice(i, 1);
    // nothing left but the two ends it started with: flat again
    if (c.line.filter((p) => seen(c, p)).every((p) => Math.abs(p.v - D.FLAT) < 1e-6 && Math.min(Math.abs(p.t - c.a), Math.abs(p.t - c.b)) < 1e-3)) delete c.line;
  }
  // Raise or lower a stretch of a piece (times in the recording) by some dB, with slopes at both ends.
  function rideStretch(c, t0, t1, db) {
    const slope = Math.min(0.5 * speedOf(c), (t1 - t0) / 4), at = (t) => (c.line ? D.lineAt(c.line, t) : D.FLAT), up = (v) => clamp(v * Math.pow(10, db / 80), 0, 1);
    const line = (c.line || []).slice(), had = [t0, t0 + slope, t1 - slope, t1].map((t) => ({ t, v: at(t) }));
    const inner = line.filter((p) => p.t > t0 + slope && p.t < t1 - slope).map((p) => ({ t: p.t, v: up(p.v) }));
    const ends = line.length ? [] : [{ t: c.a, v: D.FLAT }, { t: c.b, v: D.FLAT }];
    c.line = [...ends, ...line.filter((p) => p.t < t0 || p.t > t1), had[0], { t: had[1].t, v: up(had[1].v) }, ...inner, { t: had[2].t, v: up(had[2].v) }, had[3]]
      .sort((p, q) => p.t - q.t).filter((p, i, l) => !i || p.t - l[i - 1].t > 1e-3);
  }

  /* ------------------------------------------- how pieces come in and go out */
  // two halves of the same music, still side by side: they play straight through
  function follows(p, c) {
    if (p.rec !== c.rec || Math.abs(p.b - c.a) > 1e-6 || Math.abs(endOf(p) - c.at) > 1e-6) return false;
    const same = (x) => { const { fi, fo, ...o } = x.fx || {}; return JSON.stringify([Object.entries(o).sort(), x.line || 0, x.of]); };
    return !(p.fx && p.fx.fo != null) && !(c.fx && c.fx.fi != null) && same(p) === same(c);
  }
  // For every piece, how its two ends sound: Map of id -> { in, out }, each { kind, len } in seconds
  //   own     a fade set by hand            through  goes on into the next piece as if never cut
  //   blend   overlaps its neighbour        join     touches its neighbour
  //   soft    comes in, or goes, while another track plays     plain    none of these
  function edges(mix) {
    const heard = audible(mix), out = new Map();
    // is something else playing on another track, from before t until after it?
    const under = (c, t) => mix.clips.some((o) => o.track !== c.track && heard.has(o.track) && o.at < t - 0.05 && endOf(o) > t + 0.05);
    for (const track of mix.tracks) {
      const list = on(mix, track.id);
      list.forEach((c, k) => {
        const len = lenOf(c), one = (side, near) => {
          const own = c.fx && c.fx[side === "in" ? "fi" : "fo"], over = near ? (side === "in" ? endOf(near) - c.at : endOf(c) - near.at) : -1;
          const meets = near && over >= -TOUCH; // even with a fade of its own, what it meets matters to the other piece
          if (own != null) return { kind: "own", len: Math.min(own, len), meets, over: over > TOUCH ? over : 0 };
          if (near && over > TOUCH) return { kind: "blend", len: over, meets, over };
          if (meets) return { kind: (side === "in" ? follows(near, c) : follows(c, near)) ? "through" : "join", len: 0, meets };
          return mix.soft && under(c, side === "in" ? c.at : endOf(c)) ? { kind: "soft", len: Math.min(mix.soft, len / 2) } : { kind: "plain", len: 0 };
        };
        const e = { in: one("in", list[k - 1]), out: one("out", list[k + 1]) };
        if (e.in.len + e.out.len > len) { const s = len / (e.in.len + e.out.len); for (const x of [e.in, e.out]) if (x.kind !== "blend") x.len *= s; }
        out.set(c.id, e);
      });
    }
    return out;
  }

  /* ----------------------------------------------- what the engine has to play */
  // Convert clip-local silence to exact output samples. A seamless run may
  // contain several split clips. The short lead-in of a join plays under the
  // preceding clip and must respect its silences too.
  function silenceMarks(p, run, previous) {
    const start = Math.round(run[0].at * SR);
    function mute(from, to) {
      const at = Math.max(0, from - p.at), until = Math.min(p.n, to - p.at);
      if (at < until) p.marks.push({ at, until });
    }
    if (previous && p.at < start) {
      for (const m of previous.marks) if (m.until != null) mute(previous.at + m.at, Math.min(start, previous.at + m.until));
    }
    for (const c of run) for (const s of c.silences || []) {
      const a = Math.max(c.a, s.a), b = Math.min(c.b, s.b);
      if (a >= b) continue;
      const last = c === run[run.length - 1] && b === c.b;
      mute(Math.round(toMix(c, a) * SR), last ? p.at + p.n : Math.round(toMix(c, b) * SR));
    }
  }
  // The mix in samples: { total, parts, fi, fo, limit, plain }.
  // recLen(rec): length of a recording in seconds; edge: fade for the very start and end (the setting in Export)
  // part: { at, n, rec, seg: { a, b }, inN, chain, speed, fx, gain (dB), line, fi, fo, bi, bo, marks, of, ids }
  //       bi and bo are { n, pair }; both sides of a blend share one pair: { a, b, n }
  function job(mix, { recLen = () => Infinity, edge = 0 } = {}) {
    const heard = audible(mix), ends = edges(mix), parts = [];
    for (const track of mix.tracks) {
      if (!heard.has(track.id)) continue;
      const runs = [];
      for (const c of on(mix, track.id)) { const r = runs[runs.length - 1]; if (r && ends.get(c.id).in.kind === "through") r.push(c); else runs.push([c]); }
      let was = null;
      for (const run of runs) {
        const c = run[0], z = run[run.length - 1], chain = D.effects(c.fx), speed = speedOf(c), e = { in: ends.get(c.id).in, out: ends.get(z.id).out };
        const p = { rec: c.rec, at: Math.round(c.at * SR), seg: { a: Math.round(c.a * SR), b: Math.round(z.b * SR) }, chain, speed, fx: c.fx || {}, of: c.of, gain: ((c.fx && c.fx.gain) || 0) + (track.gain || 0), ids: run.map((x) => x.id), marks: [], fi: 0, fo: 0 };
        p.n = D.outSamples(p.seg.b - p.seg.a, chain);
        if (e.in.kind === "own" || e.in.kind === "soft") p.fi = Math.min(p.n, Math.round(e.in.len * SR));
        if (e.out.kind === "own" || e.out.kind === "soft") p.fo = Math.min(p.n - p.fi, Math.round(e.out.len * SR));
        if (was && e.in.over) blend(was, p, was.at + was.n - p.at);
        else if (was && e.in.meets) {
          was.n = p.at - was.at; was.seg.b = was.seg.a + Math.round(was.n * was.speed);
          // The new piece starts a moment early, from the music just before it, and is all there when its turn comes.
          const j = Math.min(Math.round(JOIN * SR), Math.floor(p.seg.a / speed), was.n >> 1, p.n >> 1), back = Math.round(j * speed);
          if (e.in.kind === "join" && j >= 240) { p.at -= j; p.n += j; p.seg.a -= back; blend(was, p, j); }
          else { if (!was.fo) was.marks.push({ at: was.n, l: true }); if (!p.fi) p.marks.push({ at: 0, r: true }); }
        } else if (!p.fi && p.seg.a > 0) p.marks.push({ at: 0, r: true }); // cut out of the middle of a recording: no click
        if (!e.out.meets && !p.fo && z.b < recLen(c.rec) - 1e-3) p.marks.push({ at: p.n, l: true });
        if (c.line && c.line.length) p.line = c.line.map((q) => ({ t: (q.t * SR - p.seg.a) / speed, v: q.v }));
        silenceMarks(p, run, was);
        parts.push(p);
        was = p;
      }
    }
    for (const p of parts) { p.inN = p.seg.b - p.seg.a; for (const m of p.marks) if (m.l) m.at = p.n; }
    parts.sort((p, q) => p.at - q.at);
    const total = parts.reduce((m, p) => Math.max(m, p.at + p.n), 0), F = edge > 0 && total > 8 ? Math.max(2, Math.min(Math.round(edge * SR), Math.floor(total / 3))) : 0;
    let far = 0, layered = false;
    for (const p of parts) { if (p.at < far - JOIN * SR - 1) layered = true; far = Math.max(far, p.at + p.n); }
    const changed = mix.match || parts.some((p) => p.chain || p.gain || p.line || p.fi || p.fo || p.marks.some((m) => m.until != null));
    return {
      total, parts, plain: !layered && !changed,
      fi: parts.length && !parts[0].at && !parts.some((p) => !p.at && p.fx.fi != null) ? F : 0, fo: parts.some((p) => p.at + p.n === total && p.fx.fo != null) ? 0 : F,
      ...(mix.endingFade != null ? { fo: Math.min(total, Math.round(mix.endingFade * SR)) } : {}),
      limit: layered || mix.match || parts.some((p) => p.chain || p.gain > 0 || (p.line && p.line.some((q) => q.v > D.FLAT))),
    };
  }
  function blend(p, q, n) {
    const pair = { a: p, b: q, n };
    if (n > 0) { p.bo = { n, pair }; q.bi = { n, pair }; }
  }

  // How alike the two sides of a blend are (see Likeness), from the audio itself. With different speeds or pitches
  // nothing lines up. In a long blend, only the middle matters.
  async function alike({ a, b, n }, read) {
    if (a.speed !== b.speed || (a.fx.pitch || 0) !== (b.fx.pitch || 0)) return 0;
    const m = Math.min(Math.round(n * a.speed), a.inN, b.inN), from = Math.max(0, (m >> 1) - 10 * SR), L = new D.Likeness();
    for (let o = from; o < m - from; o += 5 * SR) { const len = Math.min(5 * SR, m - from - o); L.push(await read(a, a.inN - m + o, len), await read(b, o, len)); }
    return L.result();
  }

  // Runs a job through the sound engine and yields the finished sound block by block. need: what it asks for
  //   read(part, from, length) -> two channels of the part's recording     gain(part) -> dB to add to match the volume
  //   noise(part) -> what its noise sounds like, or null                   like(pair) -> how alike a blend's sides are
  async function* render(jb, host, need, { from = 0, to = jb.total, block = SR, alive = () => true } = {}) {
    const m = host.mixer({ sr: SR, total: jb.total, from, fi: jb.fi, fo: jb.fo, limit: jb.limit });
    const voices = jb.parts.filter((p) => p.at + p.n > from).map((p, k) => ({ p, k, o: 0, pos: -1 }));
    try {
      for (let at = from; at < to;) {
        const end = Math.min(to, at + block);
        for (const v of voices) {
          const { p, k } = v;
          if (p.at >= end) break; // they're in order: nothing after this one has started
          if (v.pos >= p.at + p.n) continue;
          if (v.pos < 0) {
            const db = p.gain + (need.gain ? await need.gain(p) : 0), chain = p.chain && { ...p.chain, noise: p.chain.nr && need.noise ? await need.noise(p) : null };
            const side = async (b) => b && { n: b.n, like: need.like ? await need.like(b.pair) : 0 }, bi = await side(p.bi), bo = await side(p.bo);
            if (!alive()) return;
            const off = Math.max(0, from - p.at);
            v.o = chain ? D.chainFrom(chain, SR, off) : off;
            v.pos = p.at + off;
            await m.begin(k, { at: p.at, n: p.n, off, gain: db ? D.dbToGain(db) : 1, line: p.line, fi: p.fi, fo: p.fo, bi, bo, marks: p.marks, ...(chain ? { chain, inN: p.inN, inFrom: v.o, pre: [] } : {}) });
          }
          while (v.pos < end && v.o < p.inN) {
            const len = Math.min(Math.max(4096, Math.ceil(block * p.speed)), p.inN - v.o), ch = await need.read(p, v.o, len);
            if (!alive()) return;
            v.pos = await m.push(k, ch);
            v.o += len;
            if (!alive()) return;
          }
        }
        const out = await m.take(end);
        if (!alive()) return;
        if (out[0].length) yield out;
        at = end;
      }
      const rest = await m.finish();
      if (rest[0].length) yield rest;
    } finally { m.close(); }
  }

  /* --------------------------------------------------------------- snapping */
  // the entry of a sorted list nearest to x, as an index, or -1
  function nearest(list, x) {
    if (!list || !list.length) return -1;
    let lo = 0, hi = list.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] < x) lo = m + 1; else hi = m; }
    return lo && x - list[lo - 1] < list[lo] - x ? lo - 1 : lo;
  }
  // Where a piece wants to go when dragged near `at`: { at, line } or null when nothing's near. line: where to draw the
  // guide. o: { skip: pieces that move along, near (s), beats: rec -> beat times, playhead }
  function snapMove(mix, c, at, o) {
    const len = lenOf(c), others = mix.clips.filter((x) => !o.skip.includes(x.id)), spots = [0, ...others.flatMap((x) => [x.at, endOf(x)])];
    if (o.playhead != null) spots.push(o.playhead);
    let best = null;
    const offer = (to, line, d) => { if (to >= 0 && d <= o.near && (!best || d < best.d)) best = { at: to, line, d }; };
    for (const s of spots) { offer(s, s, Math.abs(s - at)); offer(s - len, s, Math.abs(s - len - at)); }
    if (best) return best;
    // its beats fall in with those of whatever plays at the same time
    const mine = o.beats && o.beats(c.rec), k = speedOf(c), heard = audible(mix);
    for (const x of others) {
      const theirs = o.beats && heard.has(x.track) ? o.beats(x.rec) : null, a = Math.max(at, x.at), b = Math.min(at + len, endOf(x));
      if (!theirs || !theirs.length || b - a < 0.2) continue;
      const beatNear = (t) => { const i = nearest(theirs, toRec(x, t)); return toMix(x, theirs[i]); };
      if (!mine || !mine.length) { const t = beatNear(at); offer(t, t, Math.abs(t - at)); continue; }
      const place = (i) => at + (mine[i] - c.a) / k;
      let i = nearest(mine, c.a + (a - at) * k);
      while (i < mine.length - 1 && place(i) < a) i++;
      if (place(i) > b) continue;
      let d = beatNear(place(i)) - place(i);
      const first = beatNear(place(i));
      // the average over a few beats is steadier than one alone, as long as both keep the same time
      const ds = [];
      for (let j = i; j < Math.min(mine.length, i + 8) && place(j) < b; j++) ds.push(beatNear(place(j) + d) - place(j));
      if (ds.length > 2 && ds.every((v) => Math.abs(v - d) < 0.04)) d = ds.reduce((p, v) => p + v, 0) / ds.length;
      offer(at + d, first, Math.abs(d));
    }
    return best;
  }
  // The same for one end of a piece (or any time t on it): its own beats, other pieces and the playhead.
  function snapEdge(mix, c, t, o) {
    let best = null;
    const offer = (to, d) => { if (to != null && to >= 0 && d <= o.near && (!best || d < best.d)) best = { at: to, line: to, d }; };
    for (const x of mix.clips) if (!o.skip.includes(x.id)) for (const s of [x.at, endOf(x)]) offer(s, Math.abs(s - t));
    if (o.playhead != null) offer(o.playhead, Math.abs(o.playhead - t));
    if (best) return best;
    const mine = o.beats && o.beats(c.rec), i = nearest(mine, toRec(c, t));
    if (i >= 0) offer(toMix(c, mine[i]), Math.abs(toMix(c, mine[i]) - t));
    return best;
  }
  // a split lands on the piece's own beat when there's one nearby
  function onBeat(c, t, beats) {
    const mine = beats && beats(c.rec), i = nearest(mine, toRec(c, t));
    if (i < 0) return t;
    const to = toMix(c, mine[i]);
    return Math.abs(to - t) <= ON_BEAT && to > c.at + SHORT && to < endOf(c) - SHORT ? to : t;
  }

  /* ---------------------------------------------------- choreography cues */
  // A musical cue points at a sample in one particular clip. Its saved time is
  // the absolute fallback for a detached cue, or the invariant for a lock.
  function cueTime(mix, cue) {
    if (cue.clip == null) return cue.at;
    const c = get(mix, cue.clip);
    if (!c || cue.point < c.a - 1e-7 || cue.point > c.b + 1e-7) return null;
    return toMix(c, cue.point);
  }
  function conflict(mix) {
    const cue = (mix.cues || []).find((q) => {
      if (!q.locked) return false;
      const t = cueTime(mix, q);
      return t == null || Math.abs(q.at - t) > 1 / SR;
    });
    return cue ? "This would move or remove “" + cue.label + "”. Unlock it in Form tools first." : "";
  }
  function syncCues(mix) {
    for (const q of mix.cues || []) {
      const t = cueTime(mix, q);
      if (t == null) { delete q.clip; delete q.point; }
      else if (!q.locked) q.at = t;
    }
  }
  function cueClip(mix, t, selected) {
    const heard = audible(mix);
    const available = mix.clips.filter((c) => heard.has(c.track) && c.at <= t + 1e-7 && endOf(c) >= t - 1e-7);
    const rank = (c) => (endOf(c) > t + 1e-7 ? 4 : 0) + (selected?.has(c.id) ? 2 : 0) + (c.effect ? 0 : 1);
    return available.sort((a,b) => rank(b)-rank(a) || b.at - a.at)[0];
  }
  function addCue(mix, label, at, mode, selected, count = false) {
    const cue = { id: ++mix.n, label, at, count };
    if (mode !== "time") {
      const c = cueClip(mix, at, selected);
      if (!c) { mix.n--; return null; }
      cue.clip = c.id; cue.point = toRec(c, at); cue.locked = mode === "lock";
    }
    (mix.cues ||= []).push(cue);
    return cue;
  }

  /* --------------------------------------------------- arranging a routine */
  // The draft owns its clips. A gap belongs to a position between clips, not to
  // either song. Negative gaps are crossfades. Never edit the live mix to listen.
  function sequence(source, track, combine = false, selected = null) {
    const mix = copy(source), dest = selected ? addTrack(mix, "Sequence") : mix.tracks.find((t) => t.id === track);
    const clips = combine ? mix.clips.filter((c) => !selected || selected.has(c.id)).sort((p, q) => p.at - q.at) : on(mix, track);
    const gaps = clips.slice(1).map((c, i) => combine ? 0 : c.at - endOf(clips[i]));
    const start = combine && !selected ? 0 : clips[0]?.at || 0;
    if (combine) {
      const heard = audible(mix);
      if (!heard.has(dest.id) || clips.some((c) => !heard.has(c.track))) throw Error("Unmute the tracks and turn off Solo before combining layers.");
      for (const c of clips) {
        const diff = mix.tracks.find((t) => t.id === c.track).gain - dest.gain;
        if (diff) c.fx = { ...c.fx, gain: (c.fx?.gain || 0) + diff };
        c.track = dest.id;
      }
    }
    const draft = { mix, clips, gaps, start, track: dest.id };
    if (combine) arrange(draft);
    return draft;
  }

  // Rebuild just this track. Shortening or reordering a piece may reduce
  // the available overlap. Keep intentional pauses and other tracks intact.
  function arrange({ clips, gaps, start }) {
    let shortened = false;
    clips.forEach((c, i) => {
      if (!i) { c.at = start; return; }
      const p = clips[i - 1], min = -Math.min(lenOf(p), lenOf(c)) / 2;
      if (gaps[i - 1] < min) { shortened = gaps[i - 1] < min - 1e-6 || shortened; gaps[i - 1] = min; }
      c.at = endOf(p) + gaps[i - 1];
    });
    return shortened;
  }

  // Compare different joins against the SAME two source cuts, even after
  // switching styles repeatedly. A fixed hit is where B reaches full volume.
  function transition(draft, i, base, gap, fixed, rangeA, rangeB) {
    const { clips, gaps } = draft, p = clips[i], c = clips[i + 1];
    const hit = Math.max(endOf(base.p), base.c.at);
    const b = fixed ? toRec(base.p, hit - Math.max(0, gap)) : base.p.b;
    const a = fixed ? toRec(base.c, hit + Math.min(0, gap)) : base.c.a;
    if (!Number.isFinite(gap) || !Number.isFinite(a + b)) throw Error("Choose a valid transition length.");
    if (a < rangeB.a - 1e-6)
      throw Error("No room before the incoming beat. Choose a later start in the second song or turn off Keep hit time.");
    if (b > rangeA.b + 1e-6)
      throw Error("The outgoing song ends too early to hold this hit. Use a longer pause or turn off Keep hit time.");
    const left = (b - p.a) / speedOf(p), right = (c.b - a) / speedOf(c);
    if (left < SHORT || right < SHORT || left < -2 * (gaps[i - 1] || 0) - 1e-6 || right < -2 * (gaps[i + 1] || 0) - 1e-6)
      throw Error("This would cut into the next transition or leave too little audio. Try a shorter pause.");
    if (-gap > Math.min(left, right) / 2 + 1e-6)
      throw Error("Choose a shorter crossfade. It can cover up to half of either piece.");
    p.b = Math.min(b, rangeA.b);
    c.a = Math.max(a, rangeB.a);
    // Explicit fades override automatic blends. Replace only the two facing fades.
    if (p.fx) delete p.fx.fo;
    if (c.fx) delete c.fx.fi;
    gaps[i] = gap;
    arrange(draft);
  }

  /* --------------------------------------------------------- smoother joins */
  // The two pieces that meet at a join: the piece and the one before it on its track, or else the one after it.
  function joinOf(mix, id) {
    const c = get(mix, id);
    if (!c) return null;
    const list = on(mix, c.track), k = list.indexOf(c), meet = (p, q) => p && q && endOf(p) - q.at >= -TOUCH;
    return meet(list[k - 1], c) ? [list[k - 1], c] : meet(c, list[k + 1]) ? [c, list[k + 1]] : null;
  }
  // the pair whose join is nearest to time t, on any of the tracks given
  function joinNear(mix, t, tracks) {
    let best = null;
    for (const id of tracks) on(mix, id).forEach((c, k, list) => { const p = list[k - 1]; if (p && endOf(p) - c.at >= -TOUCH) { const d = Math.abs((endOf(p) + c.at) / 2 - t); if (!best || d < best.d) best = { d, pair: [p, c] }; } });
    return best && best.pair;
  }
  // Good places to go from one recording (at about ta) to another (at about tb), best first: [{ ta, tb, cost }].
  // x and y: what Beats found in each (t0: where it began listening, when that wasn't the start). A join sounds right when what comes after it is like what would have come, and
  // what came before it is like what should have. So it compares the four beats on both sides of every pair of beats.
  // lo and hi: how far each cut may go (see joinRoom); turn: how many half steps higher the second one is played
  function joins(x, y, ta, tb, { reach = 2.6, lo = [0, 0], hi = [Infinity, Infinity], count = 8, turn = 0 } = {}) {
    const { LOOK, BANDS } = D, near = (list, t, k) => { const r = []; for (let i = 0; i < list.length; i++) if (Math.abs(list[i] - t) <= reach && list[i] > lo[k] && list[i] < hi[k]) r.push(i); return r; };
    let p = x.beats, q = y.beats, P = x.looks, Q = y.looks, side = 4, us = near(p, ta, 0), vs = near(q, tb, 1);
    const beat = us.length > 1 && vs.length > 1;
    if (!beat) { // no beat on one side: compare the sound itself, a second either way
      const times = (r) => Float64Array.from({ length: Math.floor(r.steps.length / LOOK) }, (_, i) => (r.t0 || 0) + i * r.step);
      p = times(x); q = times(y); P = x.steps; Q = y.steps; side = 10;
      us = near(p, ta, 0); vs = near(q, tb, 1);
    }
    // beats belong together as long as there's no gap between them
    const runs = (l) => { const r = new Int32Array(l.length); for (let i = 1; i < l.length; i++) r[i] = r[i - 1] + (l[i] - l[i - 1] > 1.6 * (i > 1 && r[i - 1] === r[i - 2] ? l[i - 1] - l[i - 2] : 1) ? 1 : 0); return r; };
    const ru = runs(p), rv = runs(q);
    // the same join a few beats later is no different, so only the best of each kind counts
    const kinds = new Map();
    for (const u of us) for (const v of vs) {
      let c = 0, w = 0;
      for (let k = -side; k < side; k++) {
        const i = (u + k) * LOOK, j = (v + k) * LOOK;
        if (ru[u + k] !== ru[u] || rv[v + k] !== rv[v]) continue; // past either end, or across a gap
        let loud = 0, ab = 0, aa = 1e-9, bb = 1e-9;
        for (let h = 0; h < BANDS; h++) loud += Math.abs(P[i + h] - Q[j + h]);
        for (let h = 0; h < 12; h++) { const a = P[i + BANDS + h], b = Q[j + BANDS + (((h - turn) % 12) + 12) % 12]; ab += a * b; aa += a * a; bb += b * b; }
        c += 2 * (1 - ab / Math.sqrt(aa * bb)) + loud / BANDS; w++;
      }
      if (w < side) continue;
      const cost = c / w * 8 + 0.02 * (Math.abs(p[u] - ta) + Math.abs(q[v] - tb)), kind = beat ? v - u : Math.round((q[v] - p[u]) * 5), had = kinds.get(kind);
      if (!had || cost < had.cost) kinds.set(kind, { ta: p[u], tb: q[v], cost, beat });
    }
    return [...kinds.values()].sort((m, n) => m.cost - n.cost).slice(0, count);
  }
  // Beat times are only right to within some milliseconds, so line up the two hits themselves: the same place, with tb
  // moved by up to 12 ms. read(rec, from, length) -> channels, in samples
  async function fineTune(j, p, c, read, sr = SR) {
    if (!j.beat || speedOf(p) !== speedOf(c)) return j;
    const max = Math.round(0.012 * sr), n = Math.round(0.05 * sr), a = Math.round(j.ta * sr), b = Math.round(j.tb * sr);
    const r = D.lineUp(await read(p.rec, a, n), await read(c.rec, b - max, n + 2 * max), max);
    return r.like > 0.3 ? { ...j, tb: Math.max(0, (b + r.shift) / sr) } : j;
  }
  // How far the two cuts of a join may move, { lo, hi } for each, so both pieces stay long enough for every blend they
  // have a part in, and stay inside their recordings
  function joinRoom(mix, p, c, recLen = () => Infinity) {
    const list = on(mix, p.track), i = list.indexOf(p), j = list.indexOf(c), over = Math.max(0, endOf(p) - c.at), u = over / 2 * speedOf(p), v = over / 2 * speedOf(c);
    const before = list[i - 1] ? Math.max(0, endOf(list[i - 1]) - p.at) : 0, after = list[j + 1] ? Math.max(0, endOf(c) - list[j + 1].at) : 0;
    return {
      lo: [p.a + Math.max(SHORT, 2 * over, 2 * before) * speedOf(p) - u, v],
      hi: [recLen(p.rec) - u, c.b - Math.max(SHORT, 2 * over, 2 * after) * speedOf(c) + v],
    };
  }
  // Move the join of p and c to those places. What's joined to them moves along.
  function setJoin(mix, p, c, ta, tb, recLen) {
    const over = Math.max(0, endOf(p) - c.at), was = endOf(c), list = on(mix, p.track), next = list[list.indexOf(c) + 1], { lo, hi } = joinRoom(mix, p, c, recLen);
    ta = Math.min(Math.max(ta, lo[0]), hi[0]); tb = Math.max(Math.min(tb, hi[1]), lo[1]); // never past the ends of the recordings
    p.b = ta + over / 2 * speedOf(p); // where two pieces overlap, the middle of the blend goes there
    c.a = tb - over / 2 * speedOf(c);
    // joinRoom left enough of both for the blends on either side, so the one in between can stay as it was
    c.at = endOf(p) - Math.min(over, lenOf(p) / 2, lenOf(c) / 2);
    if (next) shift(mix, p.track, next, next.at <= was + TOUCH ? endOf(c) - was : endOf(c) - next.at, list);
  }

  return {
    SR, SHORT, TOUCH, JOIN, speedOf, lenOf, endOf, toMix, toRec, get, on, lengthOf, audible, create, addTrack, put, fits, roomOn, shift,
    split, cleave, board, copyStretch, cutStretch, silenceAction, silenceStretch, remove, paste, move, trim, settle, seen, addPoint, movePoint, dropPoint, rideStretch,
    follows, edges, job, alike, render, nearest, snapMove, snapEdge, onBeat, joinOf, joinNear, joinRoom, joins, fineTune, setJoin,
    sequence, arrange, transition, cueTime, cueClip, addCue, syncCues, conflict,
  };
});
