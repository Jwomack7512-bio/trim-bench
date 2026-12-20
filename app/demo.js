/* Trim Bench — synthetic "compilation" for trying the song splitter.
   Five short original instrumentals joined the way uploads usually are:
   gaps of silence, an abrupt ending, one crossfade, and a quiet breakdown
   inside a song that should NOT be mistaken for a new track.
   generate()              -> the 5-song demo (about 8 minutes)
   generate({long: true})  -> a longer randomised set, used by the tests */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TBDemo = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  function rng(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const TBL = 2048;
  function table(harm) {
    const t = new Float32Array(TBL + 1);
    let peak = 0;
    for (let i = 0; i <= TBL; i++) {
      let v = 0;
      for (const [k, a] of harm) v += a * Math.sin(2 * Math.PI * k * i / TBL);
      t[i] = v;
      peak = Math.max(peak, Math.abs(v));
    }
    for (let i = 0; i <= TBL; i++) t[i] /= peak;
    return t;
  }
  const WAVES = {
    sine: table([[1, 1]]),
    warm: table([[1, 1], [2, 0.45], [3, 0.22], [4, 0.12], [5, 0.06]]),
    saw: table(Array.from({ length: 14 }, (_, i) => [i + 1, 1 / (i + 1)])),
    square: table(Array.from({ length: 8 }, (_, i) => [2 * i + 1, 1 / (2 * i + 1)])),
    reed: table([[1, 1], [3, 0.6], [5, 0.4], [7, 0.25], [9, 0.12]]),
  };
  const hz = (n) => 440 * Math.pow(2, (n - 69) / 12);

  function tone(o, sr, t, dur, freq, wave, gain, opt) {
    opt = opt || {};
    if (freq >= sr * 0.45) return; // above Nyquist: would alias
    const att = opt.att || 0.01, rel = opt.rel || 0.08, pan = opt.pan || 0;
    const i0 = Math.max(0, Math.round(t * sr)), i1 = Math.min(o.L.length, i0 + Math.round((dur + rel) * sr));
    const nAtt = att * sr, nDur = dur * sr, nRel = rel * sr;
    const gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
    const tbl = WAVES[wave], inc = freq * TBL / sr, dk = opt.decay ? Math.exp(-opt.decay / sr) : 1;
    let ph = (opt.phase || 0) * TBL, d = 1;
    for (let i = i0; i < i1; i++) {
      const k = i - i0;
      let e = k < nAtt ? k / nAtt : 1;
      if (k > nDur) e *= Math.max(0, 1 - (k - nDur) / nRel);
      e *= d; d *= dk;
      const ix = ph | 0, v = (tbl[ix] + (tbl[ix + 1] - tbl[ix]) * (ph - ix)) * e;
      o.L[i] += v * gl; o.R[i] += v * gr;
      ph += inc;
      if (ph >= TBL) ph -= TBL;
    }
  }

  function bell(o, sr, t, freq, gain, pan) {
    const parts = [[1, 1, 2.2], [2.76, 0.45, 3.5], [5.4, 0.22, 6]];
    for (const [r, g, dcy] of parts) tone(o, sr, t, 0.8, freq * r, "sine", gain * g, { att: 0.003, rel: 0.15, decay: dcy, pan });
  }

  function kick(o, sr, t, g) {
    const i0 = Math.round(t * sr), n = Math.round(0.4 * sr);
    let ph = 0;
    for (let k = 0; k < n && i0 + k < o.L.length; k++) {
      const tt = k / sr, f = 45 + 75 * Math.exp(-tt * 30);
      ph += 2 * Math.PI * f / sr;
      const v = Math.sin(ph) * Math.exp(-tt * 9) * g;
      o.L[i0 + k] += v; o.R[i0 + k] += v;
    }
  }

  function noiseHit(o, sr, t, g, decay, len, hp, rand, pan, body) {
    const i0 = Math.round(t * sr), n = Math.round(len * sr);
    const gl = g * Math.cos((pan + 1) * Math.PI / 4), gr = g * Math.sin((pan + 1) * Math.PI / 4);
    let prev = 0, ph = 0;
    for (let k = 0; k < n && i0 + k < o.L.length; k++) {
      const w = rand() * 2 - 1, tt = k / sr;
      let v = w - prev * hp;
      prev = w;
      if (body) { ph += 2 * Math.PI * body / sr; v = v * 0.7 + Math.sin(ph) * 0.6 * Math.exp(-tt * 25); }
      v *= Math.exp(-tt * decay);
      o.L[i0 + k] += v * gl; o.R[i0 + k] += v * gr;
    }
  }

  const PRESETS = [
    { title: "Morning Keys", bpm: 96, dur: 96, chords: [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]],
      pad: "warm", padGain: 0.10, bass: "sine", bassGain: 0.30, bassPat: "quarter",
      lead: "sine", leadGain: 0.09, leadPat: "arp8",
      kick: [0, 2], snare: [], hat: 8, hatGain: 0.03, kickGain: 0.5, fadeOut: 3 },
    { title: "Neon Run", bpm: 128, dur: 88, chords: [[62, 66, 69], [61, 64, 69], [59, 62, 66], [59, 62, 67]],
      pad: "saw", padGain: 0.045, bass: "saw", bassGain: 0.16, bassPat: "eighth",
      lead: "square", leadGain: 0.05, leadPat: "arp16",
      kick: [0, 1, 2, 3], snare: [1, 3], hat: 16, hatGain: 0.05, kickGain: 0.6, snareGain: 0.18, fadeOut: 0 },
    { title: "Deep Water", bpm: 72, dur: 104, chords: [[52, 55, 59], [48, 52, 55], [50, 54, 57], [47, 50, 54]],
      pad: "sine", padGain: 0.16, padAtt: 0.5, bass: "sine", bassGain: 0.28, bassPat: "whole",
      lead: "reed", leadGain: 0.06, leadPat: "melody",
      kick: [0], snare: [2], hat: 0, kickGain: 0.45, snareGain: 0.08, breakdown: [0.45, 0.6], fadeOut: 3 },
    { title: "Glass Bells", bpm: 104, dur: 92, chords: [[66, 70, 73], [63, 66, 70], [59, 63, 66], [61, 65, 68]],
      pad: "warm", padGain: 0.04, bass: "square", bassGain: 0.08, bassPat: "quarter",
      lead: "bell", leadGain: 0.12, leadPat: "arp8",
      kick: [0, 2], snare: [], hat: 8, hatGain: 0.025, kickGain: 0.35, fadeIn: 2.5, fadeOut: 2 },
    { title: "Last Light", bpm: 116, dur: 96, chords: [[60, 64, 67], [59, 62, 67], [57, 60, 64], [57, 60, 65]],
      pad: "reed", padGain: 0.05, bass: "saw", bassGain: 0.14, bassPat: "eighth",
      lead: "saw", leadGain: 0.05, leadPat: "melody",
      kick: [0, 2], snare: [1, 3], hat: 8, hatGain: 0.04, kickGain: 0.55, snareGain: 0.15, fadeOut: 4 },
  ];

  // Render one song. Returns its buffers and how long it is audible.
  function renderSong(sr, spec, rand) {
    const beat = 60 / spec.bpm, bar = beat * 4;
    const bars = Math.max(2, Math.round(spec.dur / bar));
    const dur = bars * bar, tail = 1.5;
    const n = Math.ceil((dur + tail) * sr);
    const o = { L: new Float32Array(n), R: new Float32Array(n) };
    const tr = spec.transpose || 0, bd = spec.breakdown;
    for (let b = 0; b < bars; b++) {
      const t0 = b * bar;
      const chord = spec.chords[b % spec.chords.length].map((x) => x + tr);
      const inBreak = bd && b >= Math.floor(bd[0] * bars) && b < Math.floor(bd[1] * bars);
      chord.forEach((nn, i) => tone(o, sr, t0, bar * 0.98, hz(nn), spec.pad, spec.padGain * (inBreak ? 0.35 : 1),
        { att: spec.padAtt || 0.05, rel: 0.35, pan: (i - 1) * 0.5, phase: i * 0.21 }));
      if (inBreak) continue;
      const root = chord[0] - 12;
      const bassN = spec.bassPat === "whole" ? 1 : spec.bassPat === "quarter" ? 4 : 8;
      for (let k = 0; k < bassN; k++) {
        const nn = root - (k % 2 && bassN === 8 ? 0 : 12);
        tone(o, sr, t0 + k * bar / bassN, bar / bassN * 0.85, hz(nn), spec.bass, spec.bassGain, { att: 0.005, rel: 0.05 });
      }
      const leadN = spec.leadPat === "arp16" ? 16 : spec.leadPat === "arp8" ? 8 : 4;
      for (let k = 0; k < leadN; k++) {
        const nn = spec.leadPat === "melody"
          ? chord[Math.floor(rand() * chord.length)] + 12 + (rand() < 0.3 ? 2 : 0)
          : chord[k % chord.length] + 12 + (Math.floor(k / chord.length) % 2) * 12;
        const t = t0 + k * bar / leadN, pan = k % 2 ? 0.4 : -0.4;
        if (spec.lead === "bell") bell(o, sr, t, hz(nn), spec.leadGain, pan);
        else tone(o, sr, t, bar / leadN * 0.8, hz(nn), spec.lead, spec.leadGain, { att: 0.006, rel: 0.06, pan });
      }
      for (const kb of spec.kick || []) kick(o, sr, t0 + kb * beat, spec.kickGain || 0.5);
      for (const sb of spec.snare || []) noiseHit(o, sr, t0 + sb * beat, spec.snareGain || 0.12, 14, 0.2, 0.5, rand, 0.1, 190);
      if (spec.hat) for (let k = 0; k < spec.hat; k++) noiseHit(o, sr, t0 + k * bar / spec.hat, spec.hatGain * (k % 2 ? 0.7 : 1), 60, 0.06, 0.95, rand, 0.3);
    }
    // song-level envelope
    let audible = spec.fadeOut ? dur : dur + 0.5;
    const fi = (spec.fadeIn || 0) * sr, fo0 = (dur - (spec.fadeOut || 0)) * sr, fo1 = dur * sr;
    for (let i = 0; i < n; i++) {
      let g = 1;
      if (fi && i < fi) g *= i / fi;
      if (spec.fadeOut) { if (i >= fo1) g = 0; else if (i > fo0) g *= (fo1 - i) / (fo1 - fo0); }
      else if (i > (dur + 0.5) * sr) g = 0;
      if (g !== 1) { o.L[i] *= g; o.R[i] *= g; }
    }
    return { o, audible, title: spec.title };
  }

  // plan: [{spec, gap, xfade}] -> one stereo buffer plus the true song positions.
  function assemble(sr, plan, lead, tail, seed) {
    const rand = rng(seed);
    const songs = plan.map((p) => Object.assign(renderSong(sr, p.spec, rand), { p }));
    let t = lead;
    const starts = [];
    songs.forEach((s, i) => {
      if (i > 0) {
        const prev = songs[i - 1], pend = starts[i - 1] + prev.audible;
        t = s.p.xfade ? pend - s.p.xfade : pend + (s.p.gap || 0);
      }
      starts.push(t);
    });
    const last = songs.length - 1;
    const total = starts[last] + songs[last].audible + tail;
    const n = Math.ceil(total * sr);
    const L = new Float32Array(n), R = new Float32Array(n);
    songs.forEach((s, i) => {
      const off = Math.round(starts[i] * sr);
      for (let k = 0; k < s.o.L.length && off + k < n; k++) { L[off + k] += s.o.L[k]; R[off + k] += s.o.R[k]; }
    });
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    const g = peak > 0 ? 0.89 / peak : 1;
    for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
    const truth = songs.map((s, i) => ({ start: starts[i], end: starts[i] + s.audible, title: s.title, transition: i ? s.p.kind || "" : "" }));
    const ch = [L, R];
    return { sampleRate: sr, length: n, duration: n / sr, numberOfChannels: 2, channels: ch, getChannelData: (c) => ch[c], truth };
  }

  function generate(opts) {
    opts = opts || {};
    const sr = opts.sampleRate || 32000;
    if (!opts.long) {
      const P = PRESETS;
      return assemble(sr, [
        { spec: P[0] },
        { spec: P[1], gap: 1.5, kind: "fade + gap" },
        { spec: P[2], gap: 0.8, kind: "abrupt + gap" },
        { spec: P[3], xfade: 3, kind: "crossfade" },
        { spec: P[4], gap: 2.0, kind: "fade + gap" },
      ], 1.0, 1.2, 11);
    }
    const rand = rng(opts.seed || 7), N = opts.songs || 10, plan = [];
    for (let i = 0; i < N; i++) {
      const base = PRESETS[opts.sameBand ? 0 : i % PRESETS.length];
      const chords = opts.sameBand ? PRESETS[i % PRESETS.length].chords : base.chords;
      const r = rand();
      const kind = i === 0 ? "" : r < 0.4 ? "fade + gap" : r < 0.65 ? "abrupt + gap" : r < 0.85 ? "crossfade" : "hard cut";
      const next = r; // decides how the *previous* song ends
      const spec = Object.assign({}, base, {
        title: base.title + " " + (i + 1), chords,
        transpose: Math.floor(rand() * 12) - 5,
        bpm: Math.round(base.bpm * (0.88 + rand() * 0.24)),
        dur: (opts.minDur || 150) + rand() * ((opts.maxDur || 260) - (opts.minDur || 150)),
        breakdown: rand() < 0.5 ? [0.4 + rand() * 0.2, 0.62 + rand() * 0.1] : null,
        fadeIn: kind === "crossfade" ? 3 : 0, fadeOut: 3,
      });
      plan.push({ spec, kind, gap: kind === "fade + gap" ? 1 + rand() * 2 : kind === "abrupt + gap" ? 0.4 + rand() : 0,
        xfade: kind === "crossfade" ? 2 + rand() * 3 : 0, _next: next });
    }
    // the song before an "abrupt" or "hard cut" transition must not fade out
    for (let i = 1; i < N; i++) if (plan[i].kind === "abrupt + gap" || plan[i].kind === "hard cut") plan[i - 1].spec.fadeOut = 0;
    return assemble(sr, plan, 1.0, 1.0, (opts.seed || 7) + 99);
  }

  return { generate, PRESETS };
});
