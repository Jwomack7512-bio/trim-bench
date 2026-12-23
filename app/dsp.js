/* Trim Bench — sound engine: noise cleanup, speed, pitch, tone, volume, loudness matching, fades, crossfades and a limiter.
   Preview and export both run through Engine, so what you hear is what gets saved.
   Audio goes through in pieces of any size, so long recordings never have to be in memory at once.

   The factory below is self-contained: it runs in the page (window.TBDsp), in Node for tests
   (module.exports) and, as text, inside a background worker (offline mode can't load worker files). */
(function (root, factory) {
  "use strict";
  const api = factory();

  /* ------------------------------------------------ in the page or a worker */
  // open() resolves to a host with the same async calls either way:
  //   host.engine(cfg) -> { begin(piece), push(channels), finish(), close() }
  //   host.meter(sampleRate, channelCount, effects?) -> { push(channels), result(), close() }
  //   host.noise(sampleRate) -> the same, learning what the noise sounds like
  // push() takes ownership of the arrays it is given.
  function pageHost() {
    const local = (m) => ({ push: async (c) => m.push(c), result: async () => m.result(), close() {} });
    return {
      worker: false,
      engine(cfg) {
        const e = new api.Engine(cfg);
        return { begin: async (p) => e.begin(p), push: async (c) => e.push(c), finish: async () => e.finish(), close() {} };
      },
      meter: (sr, nch, fx) => local(new api.Meter(sr, nch, fx)),
      noise: (sr) => local(new api.Noise(sr)),
      terminate() {},
    };
  }

  const WORKER_SRC = `
const objs = new Map();
self.onmessage = (ev) => {
  const { call, op, id, args } = ev.data;
  try {
    let out = null;
    if (op === "ping") out = "ready";
    else if (op === "engine") objs.set(id, new D.Engine(args[0]));
    else if (op === "meter") objs.set(id, new D.Meter(...args));
    else if (op === "noise") objs.set(id, new D.Noise(...args));
    else if (op === "close") objs.delete(id);
    else out = objs.get(id)[op](...args);
    const move = Array.isArray(out) ? out.filter((x) => x && x.buffer).map((x) => x.buffer) : [];
    self.postMessage({ call, out: out === undefined ? null : out }, move);
  } catch (e) { self.postMessage({ call, error: String((e && e.message) || e) }); }
};`;

  function workerHost() {
    return new Promise((resolve) => {
      let w;
      try { w = new Worker(URL.createObjectURL(new Blob(["const D = (", factory.toString(), ")();\n", WORKER_SRC], { type: "text/javascript" }))); }
      catch (e) { resolve(null); return; }
      let n = 0, objId = 0, dead = null;
      const waiting = new Map();
      const fail = (msg) => { dead = new Error(msg); for (const p of waiting.values()) p.rej(dead); waiting.clear(); };
      const call = (op, id, args, move) => new Promise((res, rej) => {
        if (dead) { rej(dead); return; }
        waiting.set(++n, { res, rej });
        w.postMessage({ call: n, op, id, args }, move || []);
      });
      w.onmessage = (ev) => {
        const p = waiting.get(ev.data.call);
        if (!p) return;
        waiting.delete(ev.data.call);
        if (ev.data.error) p.rej(new Error(ev.data.error)); else p.res(ev.data.out);
      };
      const timer = setTimeout(() => { w.terminate(); fail("timed out"); }, 15000);
      w.onerror = (ev) => { clearTimeout(timer); fail(ev.message || "the sound engine stopped"); };
      const proxy = (kind, args) => {
        const id = ++objId;
        call(kind, id, args).catch(() => {}); // a real failure shows up on the next call
        return {
          begin: (p) => call("begin", id, [p]),
          push: (c) => call("push", id, [c], c.map((x) => x.buffer)),
          finish: () => call("finish", id, []),
          result: () => call("result", id, []),
          close() { call("close", id, []).catch(() => {}); },
        };
      };
      call("ping", 0, []).then(() => {
        clearTimeout(timer);
        resolve({ worker: true, engine: (cfg) => proxy("engine", [cfg]), meter: (sr, nch, fx) => proxy("meter", [sr, nch, fx]), noise: (sr) => proxy("noise", [sr]), terminate() { w.terminate(); fail("cancelled"); } });
      }, () => { clearTimeout(timer); resolve(null); });
    });
  }
  api.pageHost = pageHost;
  api.open = async () => (typeof Worker === "function" && typeof Blob === "function" ? await workerHost() : null) || pageHost();

  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TBDsp = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";
  const CEILING_DB = -1;   // the limiter keeps peaks under this
  const TARGET_LUFS = -14; // loudness every song is matched to
  const dbToGain = (db) => Math.pow(10, db / 20);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // raised-cosine fade, 0 -> 1
  function fadeCurve(n) {
    const c = new Float32Array(n);
    for (let k = 0; k < n; k++) c[k] = 0.5 - 0.5 * Math.cos((Math.PI * k) / n);
    return c;
  }

  /* ------------------------------------------------------------- limiter */
  // Look-ahead limiter. Gain drops smoothly before a peak arrives and recovers slowly after it.
  // The delay it needs is taken out again, so its output lines up with its input.
  class Limiter {
    constructor(sr, nch, ceilingDb) {
      this.ceil = dbToGain(ceilingDb == null ? CEILING_DB : ceilingDb);
      const L = this.L = Math.max(8, Math.round(sr * 0.005));
      this.nch = nch;
      this.dl = Array.from({ length: nch }, () => new Float32Array(L));
      this.box = new Float64Array(L).fill(1);
      this.sum = L;
      this.i = 0;
      // sliding minimum over the last L samples (monotonic queue)
      this.qv = new Float64Array(L + 1); this.qt = new Float64Array(L + 1); this.qa = 0; this.qn = 0;
      this.t = 0;
      this.r = 1;
      this.rel = 1 - Math.exp(-1 / (sr * 0.12));
      this.skip = L - 1;
      this.fed = 0;
    }
    push(ch) {
      const { L, nch, dl, box, qv, qt, ceil, rel } = this, n = ch[0].length, Q = L + 1;
      const drop = Math.min(this.skip, n), out = Array.from({ length: nch }, () => new Float32Array(n - drop));
      let { sum, i, qa, qn, t, r } = this;
      for (let k = 0; k < n; k++, t++) {
        let pk = 0;
        for (let c = 0; c < nch; c++) { const v = Math.abs(ch[c][k]); if (v > pk) pk = v; }
        const g = pk > ceil ? ceil / pk : 1;
        while (qn && qv[(qa + qn - 1) % Q] >= g) qn--;
        const e = (qa + qn) % Q; qv[e] = g; qt[e] = t; qn++;
        if (qt[qa] <= t - L) { qa = (qa + 1) % Q; qn--; }
        const m = qv[qa];
        r = Math.min(m, r + (1 - r) * rel);
        if (r > 0.9999999) r = m === 1 ? 1 : r;
        sum += r - box[i]; box[i] = r;
        const a = L - sum < 1e-7 ? 1 : sum / L;
        const j = (i + 1) % L; // the sample L-1 back
        for (let c = 0; c < nch; c++) {
          dl[c][i] = ch[c][k];
          if (k >= drop) out[c][k - drop] = dl[c][j] * a;
        }
        i = j;
      }
      Object.assign(this, { sum, i, qa, qn, t, r });
      this.skip -= drop;
      this.fed += n;
      return out;
    }
    finish() {
      if (!this.fed) return Array.from({ length: this.nch }, () => new Float32Array(0));
      return this.push(Array.from({ length: this.nch }, () => new Float32Array(this.L - 1)));
    }
  }

  /* =========================================================== effects
     Noise cleanup, hum, speed, pitch and tone. Each one takes audio in pieces of any size and gives back audio that
     lines up with what went in. Positions are counted from the start of the song or section, so playing from the
     middle works on the same frames as saving the whole thing. */

  // in-place complex FFT. The inverse is fft(im, re), divided by N.
  const ffts = {};
  function getFFT(N) {
    if (ffts[N]) return ffts[N];
    const bits = Math.round(Math.log2(N)), rev = new Uint32Array(N), tw = [];
    for (let i = 0; i < N; i++) { let r = 0; for (let j = 0, x = i; j < bits; j++, x >>= 1) r = (r << 1) | (x & 1); rev[i] = r; }
    // After the first two stages, stages go two at a time. A table per step: cos and sin of 1, 2 and 3 times the angle.
    for (let h = 4; h < N; h *= h * 2 === N ? 2 : 4) {
      const one = h * 2 === N, t = new Float64Array((one ? 2 : 6) * h);
      for (let k = 0, o = 0; k < h; k++) for (let m = 1; m <= (one ? 1 : 3); m++) { const w = Math.PI * k * m / (one ? h : 2 * h); t[o++] = Math.cos(w); t[o++] = Math.sin(w); }
      tw.push({ h, one, t });
    }
    return (ffts[N] = (re, im) => {
      for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let i = 0; i < N; i += 4) { // the first two stages need no multiplying
        const a = re[i] + re[i + 1], b = im[i] + im[i + 1], c = re[i] - re[i + 1], d = im[i] - im[i + 1];
        const e = re[i + 2] + re[i + 3], f = im[i + 2] + im[i + 3], g = re[i + 2] - re[i + 3], h = im[i + 2] - im[i + 3];
        re[i] = a + e; im[i] = b + f; re[i + 2] = a - e; im[i + 2] = b - f;
        re[i + 1] = c + h; im[i + 1] = d - g; re[i + 3] = c - h; im[i + 3] = d + g;
      }
      for (const { h, one, t } of tw) {
        if (one) {
          for (let j = 0, l = h, k = 0; j < h; j++, l++, k += 2) {
            const wc = t[k], ws = t[k + 1], x = re[l], y = im[l], p = x * wc + y * ws, q = y * wc - x * ws;
            re[l] = re[j] - p; im[l] = im[j] - q; re[j] += p; im[j] += q;
          }
          continue;
        }
        for (let i = 0; i < N; i += 4 * h) {
          for (let j = i, e = i + h, k = 0; j < e; j++, k += 6) {
            const j1 = j + h, j2 = j1 + h, j3 = j2 + h;
            const br = re[j1] * t[k + 2] + im[j1] * t[k + 3], bi = im[j1] * t[k + 2] - re[j1] * t[k + 3];
            const cr = re[j2] * t[k] + im[j2] * t[k + 1], ci = im[j2] * t[k] - re[j2] * t[k + 1];
            const dr = re[j3] * t[k + 4] + im[j3] * t[k + 5], di = im[j3] * t[k + 4] - re[j3] * t[k + 5];
            const pr = re[j] + br, pi = im[j] + bi, qr = re[j] - br, qi = im[j] - bi, ur = cr + dr, ui = ci + di, vr = ci - di, vi = dr - cr;
            re[j] = pr + ur; im[j] = pi + ui; re[j2] = pr - ur; im[j2] = pi - ui;
            re[j1] = qr + vr; im[j1] = qi + vi; re[j3] = qr - vr; im[j3] = qi - vi;
          }
        }
      }
    });
  }
  const hanns = {};
  const hann = (N) => hanns[N] || (hanns[N] = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)));
  const frameSize = (sr, sec) => 1 << Math.round(Math.log2(sr * sec));

  // A stretch of two-channel audio addressed by position. Reading outside it gives silence.
  class Tape {
    constructor(start) { this.a = this.b = this.o = start; this.d = [new Float32Array(32768), new Float32Array(32768)]; }
    room(end) { // make space up to `end`
      const cap = this.d[0].length;
      if (end - this.o <= cap) return;
      const need = end - this.a;
      let size = cap;
      while (size < need * 1.5) size *= 2;
      this.d = this.d.map((x) => { const g = size > cap ? new Float32Array(size) : x; const part = x.subarray(this.a - this.o, this.b - this.o); if (g === x) { x.copyWithin(0, this.a - this.o, this.b - this.o); x.fill(0, part.length); } else g.set(part); return g; });
      this.o = this.a;
    }
    append(l, r) { this.room(this.b + l.length); this.d[0].set(l, this.b - this.o); this.d[1].set(r, this.b - this.o); this.b += l.length; }
    // add n samples of l and r, times win and g, at position p
    add(p, l, r, win, g) {
      const n = win.length;
      this.room(p + n);
      const [x, y] = this.d, o = p - this.o;
      for (let i = Math.max(0, this.a - p); i < n; i++) { const w = win[i] * g; x[o + i] += l[i] * w; y[o + i] += r[i] * w; }
      this.b = Math.max(this.b, p + n);
    }
    // copy a windowed frame starting at p
    frame(p, win, re, im) {
      const n = win.length, [x, y] = this.d, o = p - this.o, i0 = clamp(this.a - p, 0, n), i1 = clamp(this.b - p, i0, n);
      re.fill(0, 0, i0); im.fill(0, 0, i0); re.fill(0, i1); im.fill(0, i1);
      for (let i = i0; i < i1; i++) { re[i] = x[o + i] * win[i]; im[i] = y[o + i] * win[i]; }
    }
    drop(p) { this.a = clamp(p, this.a, this.b); }
    take(p) { // hand over everything before p
      const n = Math.max(0, p - this.a), s = this.a - this.o;
      this.room(p);
      const s2 = this.a - this.o, out = this.d.map((x) => x.slice(s2, s2 + n));
      this.a += n; this.b = Math.max(this.b, this.a);
      return out;
    }
  }

  // Both channels go through one transform: left as the real part, right as the imaginary part.
  // Changing bins k and N-k alike changes left and right alike, which keeps the stereo picture still.
  class Spectral {
    // change(re, im) edits the spectrum in place, or returns the one to use from `lag` frames ago (null: none yet)
    constructor(N, start, total, change, lag) {
      Object.assign(this, { N, H: N / 4, total, change, lag: lag || 0, win: hann(N), fft: getFFT(N), re: new Float64Array(N), im: new Float64Array(N) });
      this.in = new Tape(start); this.out = new Tape(start);
      this.m = Math.floor(start / this.H) - 2;
      this.done = start;
    }
    push(l, r) {
      const { N, H, total, win, re, im } = this, tape = this.in;
      tape.append(l, r);
      while (this.done < total) {
        const at = this.m * H - N / 2;
        if (tape.b < total && at + N > tape.b) break;
        tape.frame(at, win, re, im);
        this.fft(re, im);
        const s = this.change(re, im) || null, back = at - this.lag * H;
        if (s) { this.fft(s.im, s.re); this.out.add(back, s.re, s.im, win, 1 / (1.5 * N)); }
        this.m++;
        tape.drop(at + H);
        this.done = clamp(back + H, this.done, total);
      }
      return this.out.take(this.done);
    }
  }

  /* ------------------------------------------------------ noise cleanup */
  const NOISE_SEC = 0.045; // frame length
  // Learns what steady noise sounds like. Push stretches that hold nothing but noise (or mostly).
  class Noise {
    constructor(sr) { this.sr = sr; this.N = frameSize(sr, NOISE_SEC); this.frames = []; }
    push(ch) {
      const { N } = this, win = hann(N), fft = getFFT(N), l = ch[0], r = ch[1] || ch[0], re = new Float64Array(N), im = new Float64Array(N);
      for (let o = 0; o + N <= l.length && this.frames.length < 800; o += N / 2) {
        for (let i = 0; i < N; i++) { re[i] = l[o + i] * win[i]; im[i] = r[o + i] * win[i]; }
        fft(re, im);
        const p = new Float32Array(N / 2 + 1);
        for (let k = 0; k <= N / 2; k++) { const j = (N - k) % N; p[k] = (re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j]) / 2; }
        this.frames.push(p);
      }
    }
    // { power: per frequency, flat: 0 (notes) to 1 (even noise) }, or null when there was too little
    result() {
      const { frames, N, sr } = this, n = frames.length;
      if (n < 6) return null;
      // average of the quieter 70 %, so a stray sound doesn't count as noise, scaled to what even noise would give
      const keep = Math.ceil(n * 0.7), raw = new Float64Array(N / 2 + 1), v = new Float32Array(n);
      for (let k = 0; k <= N / 2; k++) {
        for (let i = 0; i < n; i++) v[i] = frames[i][k];
        v.sort();
        let a = 0;
        for (let i = 0; i < keep; i++) a += v[i];
        raw[k] = a / keep / 0.55;
      }
      const power = new Float32Array(N / 2 + 1);
      for (let k = 0; k <= N / 2; k++) power[k] = (raw[Math.max(0, k - 1)] + 2 * raw[k] + raw[Math.min(N / 2, k + 1)]) / 4 + 1e-14;
      // how even the spectrum is, weighted by where the energy sits: notes stick out of it, noise doesn't
      const bin = (f) => Math.round(f * N / sr);
      let sum = 0, even = 0;
      for (let a = bin(700); a + 16 <= Math.min(bin(8000), N / 2); a += 16) {
        let s = 0, g = 0;
        for (let k = a; k < a + 16; k++) { s += raw[k] + 1e-14; g += Math.log(raw[k] + 1e-14); }
        sum += s; even += 16 * Math.exp(g / 16);
      }
      return { power, flat: sum ? even / sum : 1 };
    }
  }

  // Where a recording is at its quietest but not silent: { ranges, level, loud } in seconds and dB, or null if
  // nothing is quiet enough to be noise alone. env: mean square level, one value every `hop` seconds.
  // A fade-out passes every level only briefly, so a level counts when enough of the recording sits at it.
  function quietSpots(env, hop, a, b) {
    const w = Math.max(1, Math.round(0.25 / hop)), st = Math.max(1, w >> 1), xs = [];
    for (let i = Math.max(0, Math.ceil(a / hop)), e = Math.min(env.length, Math.floor(b / hop)); i + w <= e; i += st) {
      let s = 0;
      for (let j = i; j < i + w; j++) s += env[j];
      xs.push({ i, db: 10 * Math.log10(s / w + 1e-12) });
    }
    if (xs.length < 8) return null;
    const by = xs.slice().sort((p, q) => p.db - q.db), loud = by[Math.floor(by.length * 0.9)].db;
    let k = by.findIndex((x) => x.db > -88);
    if (k < 0) return null;
    const need = 7;
    while (k + need - 1 < by.length && by[k + need - 1].db > by[k].db + 3) k++;
    if (k + need - 1 >= by.length || loud - by[k].db < 20) return null;
    const level = by[k].db, pick = by.slice(k).filter((x) => x.db <= level + 3).slice(0, 40).sort((p, q) => p.i - q.i), ranges = [];
    for (const x of pick) {
      const p = x.i * hop, q = (x.i + w) * hop, l = ranges[ranges.length - 1];
      if (l && p <= l.b + 1e-9) l.b = q; else ranges.push({ a: p, b: q });
    }
    return { ranges, level, loud };
  }

  // The level of the noise under a whole recording, in dB, or null when it's clean or can't be told.
  // Steady noise hardly moves from one moment to the next, which sets it apart from music that's just quiet.
  function noiseFloor(env, hop) {
    const q = quietSpots(env, hop, 0, env.length * hop);
    if (!q) return null;
    const w = Math.max(1, Math.round(0.25 / hop)), level = (i) => { let s = 0; for (let j = i; j < i + w; j++) s += env[j]; return 10 * Math.log10(s / w + 1e-12); };
    let still = 0;
    for (let i = 0; i + w <= env.length; i += w) if (level(i) < -88) still++;
    if (still >= 3) return null; // real silence somewhere: nothing is running underneath
    const steps = [];
    for (const r of q.ranges) for (let i = Math.round(r.a / hop); i + 2 * w <= Math.round(r.b / hop); i += w) steps.push(Math.abs(level(i + w) - level(i)));
    if (steps.length < 3) return null;
    steps.sort((a, b) => a - b);
    return steps[steps.length >> 1] < 0.7 ? q.level : null;
  }

  // exp(E1(v) / 2), from a table over log v
  const E1 = (() => {
    const t = new Float64Array(1200), lo = -14, hi = 4;
    for (let i = 0; i < t.length; i++) {
      const v = Math.exp(lo + (hi - lo) * i / (t.length - 1));
      let e = 0;
      if (v < 1) { e = -0.5772156649 - Math.log(v); let f = 1; for (let k = 1; k < 25; k++) { f *= -v / k; e -= f / k; } }
      else { let f = 0; for (let k = 60; k > 0; k--) f = k / (1 + k / (v + f)); e = Math.exp(-v) / (v + f); }
      t[i] = Math.exp(e / 2);
    }
    return (v) => t[Math.round(clamp((Math.log(v + 1e-30) - lo) / (hi - lo), 0, 1) * (t.length - 1))];
  })();

  // Turns down, moment by moment, the frequencies where there's only noise. strength 0..1
  function denoiser(sr, start, total, noise, strength) {
    const N = frameSize(sr, NOISE_SEC), K = N / 2 + 1, over = 1 + strength, floor = dbToGain(-(6 + 24 * strength));
    const was = new Float64Array(K), g = new Float64Array(K);
    return new Spectral(N, start, total, (re, im) => {
      for (let k = 0; k < K; k++) {
        const j = (N - k) % N, p = (re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j]) / 2, post = Math.min(1e6, p / (noise[k] * over));
        // how far the music stands above the noise, judged mostly from the moment before (Ephraim and Malah):
        // that keeps leftover noise smooth, without the usual watery chirping
        const snr = 0.97 * was[k] + 0.03 * Math.max(0, post - 1), wien = snr / (1 + snr);
        const v = Math.max(floor, Math.min(1, wien * E1(wien * post)));
        was[k] = v * v * post;
        g[k] = v;
      }
      for (let k = 0; k < K; k++) {
        const v = (g[Math.max(0, k - 1)] + 2 * g[k] + g[Math.min(K - 1, k + 1)]) / 4;
        re[k] *= v; im[k] *= v;
        if (k && k < N / 2) { re[N - k] *= v; im[N - k] *= v; }
      }
      return { re, im };
    });
  }

  /* ----------------------------------------------------- speed and pitch */
  const MED = 17, HALF = MED >> 1;
  // Swap one value for another in a sorted window of MED values starting at o.
  function swapSorted(w, o, old, v) {
    let i = o;
    while (w[i] !== old) i++;
    if (v > old) { const e = o + MED - 1; while (i < e && w[i + 1] < v) { w[i] = w[i + 1]; i++; } } else while (i > o && w[i - 1] > v) { w[i] = w[i - 1]; i--; }
    w[i] = v;
  }
  // Keeps what holds steady over time (notes) and drops what comes in short bursts (drums), by comparing
  // each point's power with its neighbours in time and in frequency.
  function noteKeeper(sr, start, total) {
    const N = frameSize(sr, NOISE_SEC), K = N / 2 + 1, near = new Float32Array(K * MED), mags = Array.from({ length: MED }, () => new Float32Array(K));
    const specs = Array.from({ length: HALF + 1 }, () => ({ re: new Float64Array(N), im: new Float64Array(N) })), fw = new Float32Array(MED);
    const lowA = 100 * N / sr, lowB = 200 * N / sr;
    let f = 0;
    return new Spectral(N, start, total, (re, im) => {
      const mag = mags[f % MED], s = specs[f % (HALF + 1)];
      for (let k = 0; k < K; k++) {
        const j = k ? N - k : 0, old = mag[k], a = re[k], b = im[k], c = re[j], d = im[j];
        const v = Math.fround(a * a + b * b + c * c + d * d);
        if (v !== old) { mag[k] = v; swapSorted(near, k * MED, old, v); }
      }
      s.re.set(re); s.im.set(im);
      f++;
      if (f <= HALF) return null;
      const mid = mags[(f - 1 - HALF) % MED], d = specs[f % (HALF + 1)], at = (k) => mid[k < 0 ? -k : k >= K ? 2 * K - 2 - k : k];
      for (let i = 0; i < MED; i++) fw[i] = at(i - HALF);
      fw.sort();
      for (let k = 0; k < K; k++) {
        if (k) swapSorted(fw, 0, at(k - HALF - 1), at(k + HALF));
        const h = near[k * MED + HALF], p = fw[HALF], low = clamp((lowB - k) / (lowB - lowA), 0, 1); // bass always counts as notes
        // when in doubt it's a note: chords with notes close together look a little like drums
        const q = p * p / 16;
        let m = (h * h + 1e-30) / (h * h + q + 1e-30);
        m += (1 - m) * low;
        d.re[k] *= m; d.im[k] *= m;
        if (k && k < N / 2) { d.re[N - k] *= m; d.im[N - k] *= m; }
      }
      return d;
    }, HALF);
  }

  // Changes the length of audio without changing its pitch. `rate`: samples of input per sample of output.
  // Notes go through a phase vocoder with locked phases, drums are laid down in short grains so they stay sharp.
  class Stretch {
    constructor(sr, start, total, rate) {
      this.total = total; this.rate = rate;
      this.keep = noteKeeper(sr, start, total);
      this.dry = new Tape(start); this.notes = new Tape(start); this.hits = new Tape(start);
      this.o0 = Math.ceil(start / rate);
      this.out = new Tape(this.o0);
      const N = this.N = frameSize(sr, 0.09), K = N / 2 + 1;
      this.H = N / 4; this.k = Math.floor(this.o0 / this.H) - 2;
      this.win = hann(N); this.fft = getFFT(N);
      this.A = { re: new Float64Array(N), im: new Float64Array(N) }; this.P = { re: new Float64Array(N), im: new Float64Array(N) };
      this.B = { re: new Float64Array(N), im: new Float64Array(N) };
      this.z = { re: new Float64Array(K).fill(1), im: new Float64Array(K) }; this.y = { re: new Float64Array(K), im: new Float64Array(K) };
      this.mag = new Float64Array(K);
      this.first = true;
      this.g = hann(frameSize(sr, 0.011)); this.gl = new Float64Array(this.g.length); this.gr = new Float64Array(this.g.length);
      this.one = new Float64Array(this.g.length).fill(1); this.half = this.one.subarray(0, this.g.length / 2);
      this.tail = [new Float64Array(this.g.length / 2), new Float64Array(this.g.length / 2)];
      this.gm = Math.floor(this.o0 / (this.g.length / 2)) - 2;
      // Airy, noise-like sound (cymbals, breath) loses 1 to 3 dB when frames overlap out of step; notes don't.
      // So the level going in and coming out is compared in B bands, over about 0.7 s, and the difference made up.
      const B = this.nb = 14, lo = Math.log(100), hi = Math.log(sr / 2);
      this.raw = new Tape(this.o0); this.ones = new Float64Array(this.H).fill(1);
      this.heard = { l: new Float64Array(N), r: new Float64Array(N), re: new Float64Array(N), im: new Float64Array(N) };
      this.went = []; this.sumIn = new Float64Array(B); this.sumOut = new Float64Array(B); this.lift = new Float64Array(B).fill(1); this.gain = new Float64Array(K).fill(1);
      this.fade = Math.exp(-2 * this.H / (0.7 * sr));
      this.band = Float64Array.from({ length: K }, (_, k) => clamp((Math.log(Math.max(1, k * sr / N)) - lo) / (hi - lo), 0, 1) * (B - 1));
    }
    // power per band; `by`: gains to take out again, per bin
    inBands(re, im, by) {
      const { N, nb, band } = this, e = new Float64Array(nb);
      for (let k = 1; k < N / 2; k++) { const j = N - k, g = by ? by[k] : 1; e[Math.round(band[k])] += (re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j]) / (g * g); }
      return e;
    }
    // after frame k is laid down, the stretch from `at` up to the next frame is finished
    settle(at) {
      const { N, H, heard, went, sumIn, sumOut, lift, fade, win } = this, seg = this.raw.take(at + H), n = seg[0].length;
      if (n) this.out.add(at + H - n, seg[0], seg[1], n === H ? this.ones : this.ones.subarray(0, n), 1);
      for (const [x, s] of [[heard.l, seg[0]], [heard.r, seg[1]]]) { x.copyWithin(0, H); x.fill(0, N - H); x.set(s, N - n); }
      if (went.length < 4) return;
      const before = went.shift(); // the frame that covers what's in `heard` now
      if (this.k & 1) return; // every other frame is plenty
      for (let i = 0; i < N; i++) { heard.re[i] = heard.l[i] * win[i]; heard.im[i] = heard.r[i] * win[i]; }
      this.fft(heard.re, heard.im);
      const after = this.inBands(heard.re, heard.im, this.gain), nb = this.nb;
      for (let b = 0; b < nb; b++) { sumIn[b] = sumIn[b] * fade + before[b]; sumOut[b] = sumOut[b] * fade + after[b]; }
      for (let b = 0; b < nb; b++) {
        // a band that's nearly empty next to a strong one only holds spill from it: leave it be
        const spill = 1e-3 * Math.max(b ? sumIn[b - 1] : 0, b + 1 < nb ? sumIn[b + 1] : 0) + 1e-9;
        lift[b] = Math.sqrt(clamp((sumIn[b] + spill) / (sumOut[b] + spill), 1, 2.2));
      }
      for (let k = 0; k < this.gain.length; k++) { const b = this.band[k] | 0; this.gain[k] = lift[b] + (b + 1 < nb ? (lift[b + 1] - lift[b]) * (this.band[k] - b) : 0); }
    }
    // more input; returns finished output, up to (not including) position `end` at the most
    push(l, r, end) {
      const { dry, notes, hits, out, N, H, rate, total } = this;
      dry.append(l, r);
      const h = this.keep.push(l, r), d = dry.take(this.keep.done);
      notes.append(h[0], h[1]);
      hits.append(d[0].map((v, i) => v - h[0][i]), d[1].map((v, i) => v - h[1][i]));
      const over = notes.b >= total;
      let doneN = 0, doneH = 0;
      for (;; this.k++) {
        const t = Math.round(this.k * H * rate), at = this.k * H - N / 2;
        doneN = at;
        if (at >= end || (!over && t + N / 2 > notes.b)) break;
        this.frame(t, at);
        this.settle(at);
        notes.drop(Math.min(t, Math.round((this.k + 1) * H * rate) - H) - N / 2);
      }
      const G = this.g.length, S = G / 2;
      for (;; this.gm++) {
        const t = Math.round(this.gm * S * rate), at = this.gm * S - S;
        doneH = at;
        if (at >= end || (!over && t + S > hits.b)) break;
        this.grain(t, at, S);
        hits.drop(Math.round((this.gm + 1) * S * rate) - S);
      }
      this.done = clamp(Math.min(doneN, doneH), this.o0, end);
      return out.take(this.done);
    }
    // The next grain of the drums, blended with the one before. Two grains that are alike add up to full level,
    // two that aren't would come out quieter, so the blend allows for how alike they are.
    grain(t, at, S) {
      const { gl, gr, tail, g, one } = this, [tl, tr] = tail;
      this.hits.frame(t - S, one, gl, gr);
      let ab = 0, aa = 0, bb = 0;
      for (let i = 0; i < S; i++) { ab += tl[i] * gl[i] + tr[i] * gr[i]; aa += tl[i] * tl[i] + tr[i] * tr[i]; bb += gl[i] * gl[i] + gr[i] * gr[i]; }
      const like = aa * bb > 1e-24 ? clamp(ab / Math.sqrt(aa * bb), 0, 1) : 1;
      for (let i = 0; i < S; i++) {
        const u = g[i], d = 1 - u, k = 1 / Math.sqrt(u * u + d * d + 2 * like * u * d);
        tl[i] = (tl[i] * d + gl[i] * u) * k; tr[i] = (tr[i] * d + gr[i] * u) * k;
      }
      this.out.add(at, tl, tr, this.half, 1);
      tl.set(gl.subarray(S)); tr.set(gr.subarray(S));
    }
    frame(t, at) {
      const { N, win, fft, notes, B, z, y, mag } = this, K = N / 2 + 1, prev = this.P, A = this.A;
      notes.frame(t - N / 2, win, A.re, A.im); fft(A.re, A.im);
      const Are = A.re, Aim = A.im;
      this.went.push(this.inBands(Are, Aim));
      if (!this.first) {
        notes.frame(t - this.H - N / 2, win, B.re, B.im); fft(B.re, B.im);
        for (let k = 0; k < K; k++) { const j = (N - k) % N; mag[k] = Are[k] * Are[k] + Aim[k] * Aim[k] + Are[j] * Are[j] + Aim[j] * Aim[j]; }
        // Each peak in the spectrum turns by as much as it really turned over one output step; the bins around it follow along.
        let from = 0, k = 0;
        while (k < K) {
          while (k + 1 < K && !((k < 1 || mag[k] >= mag[k - 1]) && (k < 2 || mag[k] >= mag[k - 2]) && mag[k] > mag[k + 1] && (k + 2 >= K || mag[k] >= mag[k + 2]))) k++;
          const pk = k;
          let to = K;
          if (pk + 1 < K) { // up to the lowest point before the next peak
            let q = pk + 1;
            while (q + 1 < K && !(mag[q] >= mag[q - 1] && q > pk + 1 && (mag[q] >= mag[q - 2]) && mag[q] > mag[q + 1] && (q + 2 >= K || mag[q] >= mag[q + 2]))) q++;
            if (q + 1 < K) { let lo = pk + 1; for (let i = pk + 1; i < q; i++) if (mag[i] < mag[lo]) lo = i; to = lo; k = q; } else k = K;
          } else k = K;
          let cr = 0, ci = 0;
          const j = (N - pk) % N;
          cr = prev.re[pk] * B.re[pk] + prev.im[pk] * B.im[pk] + prev.re[j] * B.re[j] + prev.im[j] * B.im[j];
          ci = prev.im[pk] * B.re[pk] - prev.re[pk] * B.im[pk] - prev.im[j] * B.re[j] + prev.re[j] * B.im[j];
          let a = z.re[pk] * cr - z.im[pk] * ci, b = z.re[pk] * ci + z.im[pk] * cr;
          const m = Math.hypot(a, b);
          if (m > 1e-20) { a /= m; b /= m; } else { a = 1; b = 0; }
          for (let i = from; i < to; i++) { y.re[i] = a; y.im[i] = b; }
          from = to;
        }
        this.z = y; this.y = z;
      }
      this.first = false;
      // turn a copy: the next step still needs this frame as it was
      const Z = this.z, Y = prev, { gain } = this;
      for (let k = 0; k < K; k++) {
        const c = Z.re[k] * gain[k], s = Z.im[k] * gain[k];
        Y.re[k] = Are[k] * c - Aim[k] * s; Y.im[k] = Are[k] * s + Aim[k] * c;
        if (k && k < N / 2) { const j = N - k; Y.re[j] = Are[j] * c + Aim[j] * s; Y.im[j] = Aim[j] * c - Are[j] * s; }
      }
      fft(Y.im, Y.re);
      this.raw.add(at, Y.re, Y.im, win, 1 / (1.5 * N));
      this.P = A; this.A = Y;
    }
  }

  // Reads audio at a different rate: `step` samples of input per sample of output (windowed sinc).
  const SINC = 16, SRES = 512;
  let sincT = null;
  function sinc() {
    if (sincT) return sincT;
    const i0 = (x) => { let s = 1, t = 1; for (let k = 1; k < 40; k++) { t *= (x / 2 / k) ** 2; s += t; } return s; }, B = 8.5;
    sincT = new Float64Array(SINC * SRES + 2);
    for (let i = 0; i <= SINC * SRES; i++) { const t = i / SRES; sincT[i] = (t ? Math.sin(Math.PI * t) / (Math.PI * t) : 1) * i0(B * Math.sqrt(Math.max(0, 1 - (t / SINC) ** 2))) / i0(B); }
    return sincT;
  }
  class Resample {
    constructor(start, step) { this.step = step; this.fc = Math.min(1, 0.985 / step); this.half = Math.ceil(SINC / this.fc) + 1; this.in = new Tape(start); }
    // finished output from position `from`, up to `end`. over: no more input is coming
    push(l, r, from, end, over) {
      const { step, fc, half } = this, tape = this.in, T = sinc();
      tape.append(l, r);
      const e = over ? end : Math.min(end, Math.floor((tape.b - half - 1) / step));
      const n = Math.max(0, e - from), out = [new Float32Array(n), new Float32Array(n)], [x, y] = tape.d;
      for (let j = 0; j < n; j++) {
        const u = (from + j) * step, i0 = Math.max(tape.a, Math.ceil(u - SINC / fc)), i1 = Math.min(tape.b - 1, Math.floor(u + SINC / fc));
        let a = 0, b = 0;
        for (let i = i0; i <= i1; i++) {
          const q = Math.abs(u - i) * fc * SRES, k = q | 0, w = T[k] + (T[k + 1] - T[k]) * (q - k);
          a += x[i - tape.o] * w; b += y[i - tape.o] * w;
        }
        out[0][j] = a * fc; out[1][j] = b * fc;
      }
      tape.drop(Math.floor((from + n) * step) - half);
      return out;
    }
  }
  // Speed keeps the pitch, pitch keeps the length: stretch first, then read the result faster or slower.
  class SpeedPitch {
    constructor(sr, start, total, outTotal, speed, pitch) {
      const r = Math.pow(2, pitch / 12), rate = speed / r;
      this.speed = speed; this.r = r; this.total = total; this.outTotal = outTotal;
      this.pos = this.o0 = Math.ceil(start / speed);
      this.st = Math.abs(rate - 1) > 1e-6 ? new Stretch(sr, start, total, rate) : null;
      this.rs = r !== 1 ? new Resample(this.st ? this.st.o0 : start, r) : null;
      this.mid = this.rs ? Math.ceil(outTotal * r) + this.rs.half + 1 : outTotal; // how much of the stretched audio is needed
      this.got = start;
    }
    push(l, r) {
      this.got += l.length;
      const over = this.got >= this.total;
      let x = this.st ? this.st.push(l, r, this.mid) : [l, r];
      if (this.rs) x = this.rs.push(x[0], x[1], this.pos, this.outTotal, over);
      this.pos += x[0].length;
      return x;
    }
  }

  /* ------------------------------------------------------- tone and hum */
  class Biquad { // normalised [b0, b1, b2, a1, a2]
    constructor(c) { this.c = c; this.z0 = 0; this.z1 = 0; }
    run(x) {
      const [b0, b1, b2, a1, a2] = this.c;
      let { z0, z1 } = this;
      for (let i = 0; i < x.length; i++) { const v = x[i], y = b0 * v + z0; z0 = b1 * v - a1 * y + z1; z1 = b2 * v - a2 * y; x[i] = y; }
      if (Math.abs(z0) < 1e-25) z0 = 0;
      if (Math.abs(z1) < 1e-25) z1 = 0;
      this.z0 = z0; this.z1 = z1;
    }
  }
  const TONE = { bass: 200, mid: 1000, high: 4000 }; // Hz
  // kind: bass (everything low), mid (around the middle), high (everything high)
  function toneFilter(kind, sr, f, db) {
    const A = Math.pow(10, db / 40), w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, c = Math.cos(w), s = Math.sin(w);
    if (kind === "mid") { const al = s / (2 * 0.6), a0 = 1 + al / A; return [(1 + al * A) / a0, -2 * c / a0, (1 - al * A) / a0, -2 * c / a0, (1 - al / A) / a0]; }
    const al = s / 2 * Math.SQRT2, q = 2 * Math.sqrt(A) * al, g = kind === "bass" ? 1 : -1;
    const a0 = (A + 1) + g * (A - 1) * c + q;
    return [A * ((A + 1) - g * (A - 1) * c + q) / a0, g * 2 * A * ((A - 1) - g * (A + 1) * c) / a0, A * ((A + 1) - g * (A - 1) * c - q) / a0, -g * 2 * ((A - 1) + g * (A + 1) * c) / a0, ((A + 1) + g * (A - 1) * c - q) / a0];
  }
  // a dip about 3 Hz wide
  function notch(sr, f) { const w = 2 * Math.PI * f / sr, al = Math.tan(Math.PI * 3 / sr), a0 = 1 + al, c = -2 * Math.cos(w) / a0; return [1 / a0, c, 1 / a0, c, (1 - al) / a0]; }

  /* --------------------------------------------------------- all of them */
  // cfg: { nr 0..100, noise (from Noise), hum Hz, speed, pitch (semitones), bass, mid, high (dB) }, all optional
  const hasFilters = (c) => !!(c && ((c.nr && c.noise) || c.hum || c.bass || c.mid || c.high));
  const hasSpeed = (c) => !!(c && ((c.speed || 1) !== 1 || c.pitch));
  const outSamples = (n, c) => (c && c.speed && c.speed !== 1 ? Math.max(1, Math.round(n / c.speed)) : n);
  // Which input to start from to get the output at `off` right: the effects need a moment to settle first.
  function chainFrom(cfg, sr, off) {
    if (!off) return 0;
    const warm = (cfg.nr && cfg.noise ? 1.5 : 0) + (cfg.hum ? 0.7 : 0) + (hasSpeed(cfg) ? 0.6 : 0) + 0.2;
    return Math.max(0, Math.floor((off * (cfg.speed || 1) - warm * sr) / 4096) * 4096);
  }
  class Chain {
    // n: input length; outN: output length; from: where the input we get starts; pre: joins inside the piece, tapered
    // over T samples. heard: for measuring loudness. It leaves speed and pitch out and moves the tone filters
    // instead, which measures the same and is much faster.
    constructor(sr, nch, cfg, { n, outN, from = 0, pre = [], T = 1, heard = false }) {
      this.pre = pre; this.T = T; this.at = from; this.nch = nch;
      const speed = cfg.speed || 1, sp = hasSpeed(cfg) && !heard, move = heard ? Math.pow(2, -(cfg.pitch || 0) / 12) : 1;
      this.pos = sp ? Math.ceil(from / speed) : from;
      this.pairs = [];
      for (let c = 0; c < nch; c += 2) {
        const one = [];
        if (cfg.nr && cfg.noise) one.push(denoiser(sr, from, n, cfg.noise, cfg.nr / 100));
        if (cfg.hum) { const f = []; for (let k = 1; k <= 10 && cfg.hum * k < sr * 0.45; k++) f.push(notch(sr, cfg.hum * k)); one.push(this.filters(f)); }
        if (sp) one.push(new SpeedPitch(sr, from, n, outN, speed, cfg.pitch || 0));
        const tone = ["bass", "mid", "high"].filter((k) => cfg[k]).map((k) => toneFilter(k, sr, TONE[k] * move, cfg[k]));
        if (tone.length) one.push(this.filters(tone));
        this.pairs.push(one);
      }
    }
    filters(cs) {
      const l = cs.map((c) => new Biquad(c)), r = cs.map((c) => new Biquad(c));
      return { push(x, y) { for (const f of l) f.run(x); for (const f of r) f.run(y); return [x, y]; } };
    }
    push(ch) {
      const a = this.at, len = ch[0].length, b = a + len, out = [];
      for (const x of ch) for (const m of this.pre) {
        for (let k = Math.max(0, m - b), e = Math.min(this.T, m - a); k < e; k++) x[m - 1 - k - a] *= k / this.T;
        for (let k = Math.max(0, a - m), e = Math.min(this.T, b - m); k < e; k++) x[m + k - a] *= k / this.T;
      }
      this.at = b;
      this.pairs.forEach((one, i) => {
        let l = ch[2 * i], r = ch[2 * i + 1] || new Float32Array(len);
        for (const s of one) [l, r] = s.push(l, r);
        out.push(l);
        if (2 * i + 1 < this.nch) out.push(r);
      });
      return out;
    }
  }

  /* -------------------------------------------------------------- engine */
  // Turns a run of pieces into one continuous output.
  // cfg:   { sr, nch, total, from?, fi?, fo?, limit? }  lengths in samples
  //        total  length of the whole output; from: where in it we start (preview from the middle)
  //        fi/fo  fade over the start and end of the whole output
  // piece: { n, off?, gain?, fi?, fo?, marks?, xin?, xout?, chain?, inN?, inFrom?, pre? }
  //        n      its full length; off: where in it the audio we push starts
  //        marks  [{ at, l, r }] cut points that get a short click-free taper before (l) and after (r)
  //        xin/xout  samples that overlap the piece before / after it (crossfade).
  //                  A piece's own fade (fi/fo) replaces the crossfade's curve on that side.
  //        chain  effects (see Chain). Then n and off count finished samples, inN is the length of the audio
  //               before them, inFrom where in it we start (chainFrom) and pre the joins inside it.
  class Engine {
    constructor(cfg) {
      this.sr = cfg.sr; this.nch = cfg.nch; this.total = cfg.total;
      this.pos = cfg.from || 0;
      this.T = Math.max(2, Math.min(Math.round(0.005 * cfg.sr), Math.floor(cfg.total / 8)));
      this.fi = cfg.fi ? fadeCurve(cfg.fi) : null;
      this.fo = cfg.fo ? fadeCurve(cfg.fo) : null;
      this.lim = cfg.limit ? new Limiter(cfg.sr, cfg.nch) : null;
      this.ov = null;
      this.p = null;
    }
    begin(piece) {
      if (this.p) this.ov = this.p.tail;
      const p = this.p = Object.assign({ off: 0, gain: 1, fi: 0, fo: 0, marks: [], xin: 0, xout: 0 }, piece);
      p.at = p.off;
      p.fx = p.chain ? new Chain(this.sr, this.nch, p.chain, { n: p.inN, outN: p.n, from: p.inFrom || 0, pre: p.pre, T: this.T }) : null;
      p.drop = p.fx ? p.off - p.fx.pos : 0; // what comes out before `off` was only there to settle the effects
      p.cfi = p.fi ? fadeCurve(p.fi) : null;
      p.cfo = p.fo ? fadeCurve(p.fo) : null;
      p.tail = p.xout ? Array.from({ length: this.nch }, () => new Float32Array(p.xout)) : null;
    }
    push(ch) {
      const p = this.p, n = p.n, a = p.at, T = this.T;
      if (p.fx) {
        ch = p.fx.push(ch);
        const d = Math.min(p.drop, ch[0].length);
        if (d) { p.drop -= d; ch = ch.map((x) => x.slice(d)); }
      }
      const b = a + ch[0].length;
      for (const x of ch) {
        for (const m of p.marks) {
          if (m.at - T >= b || m.at + T <= a) continue;
          if (m.l) for (let k = Math.max(0, m.at - b), e = Math.min(T, m.at - a); k < e; k++) x[m.at - 1 - k - a] *= k / T;
          if (m.r) for (let k = Math.max(0, a - m.at), e = Math.min(T, b - m.at); k < e; k++) x[m.at + k - a] *= k / T;
        }
        if (p.gain !== 1) for (let i = 0; i < x.length; i++) x[i] *= p.gain;
        if (p.cfi) for (let i = a; i < Math.min(b, p.fi); i++) x[i - a] *= p.cfi[i];
        if (p.cfo) for (let i = Math.max(a, n - p.fo); i < b; i++) x[i - a] *= p.cfo[n - 1 - i];
        if (p.xin && !p.cfi) for (let i = a; i < Math.min(b, p.xin); i++) x[i - a] *= Math.sin((Math.PI / 2) * (i + 0.5) / p.xin);
        if (p.xout && !p.cfo) for (let i = Math.max(a, n - p.xout); i < b; i++) x[i - a] *= Math.cos((Math.PI / 2) * (i - (n - p.xout) + 0.5) / p.xout);
      }
      p.at = b;
      // the end of this piece waits for the start of the next one
      const e = clamp(n - p.xout, a, b);
      if (e < b) ch.forEach((x, c) => p.tail[c].set(x.subarray(e - a), e - (n - p.xout)));
      const out = e < b ? ch.map((x) => x.slice(0, e - a)) : ch;
      if (p.xin && this.ov) out.forEach((x, c) => { const o = this.ov[c]; for (let i = a; i < Math.min(e, p.xin); i++) x[i - a] += o[i]; });
      return this.emit(out);
    }
    emit(ch) {
      const a = this.pos, b = a + ch[0].length, n = this.total;
      for (const x of ch) {
        if (this.fi) for (let i = a; i < Math.min(b, this.fi.length); i++) x[i - a] *= this.fi[i];
        if (this.fo) for (let i = Math.max(a, n - this.fo.length); i < Math.min(b, n); i++) x[i - a] *= this.fo[n - 1 - i];
      }
      this.pos = b;
      return this.lim ? this.lim.push(ch) : ch;
    }
    finish() {
      return this.lim ? this.lim.finish() : Array.from({ length: this.nch }, () => new Float32Array(0));
    }
  }

  // Where each piece starts in the output, and how far neighbours overlap.
  // ns: piece lengths; xf: wanted crossfade. An overlap never takes more than half of either piece.
  function layout(ns, xf) {
    const at = [], x = [];
    let o = 0;
    ns.forEach((n, k) => {
      const v = k && xf > 0 ? Math.min(Math.round(xf), Math.floor(n / 2), Math.floor(ns[k - 1] / 2)) : 0;
      x.push(v);
      at.push(o - v);
      o += n - v;
    });
    return { at, x, total: o }; // x[k]: overlap between piece k-1 and piece k
  }

  /* ------------------------------------------------------------ loudness */
  // Integrated loudness as broadcasters measure it (ITU-R BS.1770-4 / EBU R128), in LUFS.
  class Meter {
    // fx: { chain, n, pre } measures the audio as it sounds after its effects
    constructor(sr, nch, fx) {
      this.nch = nch;
      this.fx = fx && hasFilters(fx.chain) ? new Chain(sr, nch, fx.chain, { n: fx.n, outN: fx.n, pre: fx.pre, T: Math.round(0.005 * sr), heard: true }) : null;
      const move = fx && fx.chain && fx.chain.pitch ? Math.pow(2, -fx.chain.pitch / 12) : 1; // hear a pitch change without making it
      const shelf = () => {
        const f0 = 1681.974450955533 * move, G = 3.999843853973347, Q = 0.7071752369554196;
        const K = Math.tan(Math.PI * f0 / sr), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
        return [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
      };
      const highpass = () => {
        const f0 = 38.13547087602444 * move, Q = 0.5003270373238773, K = Math.tan(Math.PI * f0 / sr), a0 = 1 + K / Q + K * K;
        return [1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
      };
      this.f1 = shelf(); this.f2 = highpass();
      this.z = Array.from({ length: nch }, () => new Float64Array(4));
      this.hop = Math.max(1, Math.round(sr * 0.1)); // 400 ms blocks, one every 100 ms
      this.hops = []; this.acc = 0; this.k = 0; this.peak = 0;
    }
    push(ch) {
      if (this.fx) ch = this.fx.push(ch);
      const n = ch[0].length, [b0, b1, b2, a1, a2] = this.f1, [c0, c1, c2, d1, d2] = this.f2;
      let i = 0;
      while (i < n) {
        const e = Math.min(n, i + this.hop - this.k);
        let acc = 0;
        for (let c = 0; c < this.nch; c++) {
          const x = ch[c], z = this.z[c];
          let z0 = z[0], z1 = z[1], z2 = z[2], z3 = z[3], pk = this.peak;
          for (let j = i; j < e; j++) {
            const v = x[j], av = v < 0 ? -v : v;
            if (av > pk) pk = av;
            const y = b0 * v + z0; z0 = b1 * v - a1 * y + z1; z1 = b2 * v - a2 * y;
            const w = c0 * y + z2; z2 = c1 * y - d1 * w + z3; z3 = c2 * y - d2 * w;
            acc += w * w;
          }
          this.peak = pk;
          const tiny = (q) => (q < 1e-25 && q > -1e-25 ? 0 : q); // very small numbers are slow to compute with
          z[0] = tiny(z0); z[1] = tiny(z1); z[2] = tiny(z2); z[3] = tiny(z3);
        }
        this.acc += acc;
        this.k += e - i;
        i = e;
        if (this.k === this.hop) { this.hops.push(this.acc); this.acc = 0; this.k = 0; }
      }
    }
    result() {
      const h = this.hops, blocks = [];
      if (h.length < 4) {
        const n = h.length * this.hop + this.k;
        if (n) blocks.push((h.reduce((a, v) => a + v, 0) + this.acc) / n);
      } else {
        for (let i = 3; i < h.length; i++) blocks.push((h[i] + h[i - 1] + h[i - 2] + h[i - 3]) / (4 * this.hop));
      }
      const lk = (z) => -0.691 + 10 * Math.log10(z);
      const mean = (xs) => xs.reduce((a, v) => a + v, 0) / xs.length;
      const loud = blocks.filter((z) => z > 0 && lk(z) > -70);
      if (!loud.length) return { lufs: -Infinity, peak: this.peak };
      const gate = lk(mean(loud)) - 10;
      return { lufs: lk(mean(loud.filter((z) => lk(z) > gate))), peak: this.peak };
    }
  }

  // dB to add so something this loud reaches the target. Near-silence is left alone.
  function matchDb(lufs) {
    if (!(lufs > -60)) return 0;
    return clamp(TARGET_LUFS - lufs, -30, 24);
  }

  return { CEILING_DB, TARGET_LUFS, dbToGain, fadeCurve, Limiter, Engine, layout, Meter, matchDb, Noise, quietSpots, noiseFloor, hasFilters, hasSpeed, outSamples, chainFrom, getFFT };
});
