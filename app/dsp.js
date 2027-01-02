/* Trim Bench — sound engine: noise cleanup, drums and bass line, speed, pitch, tone, volume, loudness matching, fades,
   crossfades, layers and a limiter, plus finding the beat.
   Preview and export both run through Engine (or Mixer, for layers), so what you hear is what gets saved.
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
  //   host.beats(sampleRate) -> the same, finding the beat
  //   host.mixer(cfg) -> { begin(k, piece), push(k, channels), take(to), finish(), close() }, for pieces in layers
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
      beats: (sr) => local(new api.Beats(sr)),
      mixer(cfg) {
        const m = new api.Mixer(cfg);
        return { begin: async (k, p) => m.begin(k, p), push: async (k, c) => m.push(k, c), take: async (to) => m.take(to), finish: async () => m.finish(), close() {} };
      },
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
    else if (op === "beats") objs.set(id, new D.Beats(...args));
    else if (op === "mixer") objs.set(id, new D.Mixer(args[0]));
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
      const buffers = (c) => c.map((x) => x.buffer);
      const proxy = (kind, args) => {
        const id = ++objId;
        call(kind, id, args).catch(() => {}); // a real failure shows up on the next call
        const own = kind === "mixer" ? {
          begin: (k, p) => call("begin", id, [k, p]),
          push: (k, c) => call("push", id, [k, c], buffers(c)),
          take: (to) => call("take", id, [to]),
        } : {
          begin: (p) => call("begin", id, [p]),
          push: (c) => call("push", id, [c], buffers(c)),
          result: () => call("result", id, []),
        };
        return { ...own, finish: () => call("finish", id, []), close() { call("close", id, []).catch(() => {}); } };
      };
      call("ping", 0, []).then(() => {
        clearTimeout(timer);
        resolve({ worker: true, engine: (cfg) => proxy("engine", [cfg]), meter: (sr, nch, fx) => proxy("meter", [sr, nch, fx]), noise: (sr) => proxy("noise", [sr]), beats: (sr) => proxy("beats", [sr]), mixer: (cfg) => proxy("mixer", [cfg]), terminate() { w.terminate(); fail("cancelled"); } });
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

  /* -------------------------------------------- volume points and blending */
  // The volume line across a piece: points { t, v } in order of t. v is a height from 0 (silence) to 1, and 0.7 changes
  // nothing. Between points it moves evenly along that scale, so a ride down to silence sounds even all the way.
  const FLAT = 0.7;
  const lineGain = (v) => { const u = v / FLAT; return u * u * u * u; };
  const lineHeight = (db) => FLAT * Math.pow(10, db / 80);
  function lineAt(line, t) {
    let i = 0;
    while (i < line.length && line[i].t <= t) i++;
    const p = line[i - 1], q = line[i];
    return p && q ? p.v + (q.v - p.v) * ((t - p.t) / (q.t - p.t)) : p ? p.v : q ? q.v : FLAT;
  }
  // multiply samples [a, b) of a piece by the line across it
  function rideLine(ch, a, b, line) {
    let i = 0;
    for (let s = a; s < b;) {
      while (i < line.length && line[i].t <= s) i++;
      const p = line[i - 1], q = line[i], e = q ? Math.min(b, Math.ceil(q.t)) : b;
      if (p && q && p.v !== q.v) for (; s < e; s++) { const g = lineGain(p.v + (q.v - p.v) * ((s - p.t) / (q.t - p.t))); for (const x of ch) x[s - a] *= g; }
      else {
        const v = p ? p.v : q.v, g = lineGain(v);
        if (v !== FLAT) for (const x of ch) for (let k = s; k < e; k++) x[k - a] *= g;
        s = e;
      }
    }
  }

  // Two pieces blending into each other: how loud the one coming in is, x (0 to 1) of the way through. The one going
  // out is the same, mirrored. The same sound on both sides adds up to more than two different ones, so the curve
  // allows for how alike they are (see Likeness) and the level holds steady.
  function blendGain(x, like) {
    const u = 0.5 - 0.5 * Math.cos(Math.PI * x), d = 1 - u;
    return u / Math.sqrt(u * u + d * d + 2 * like * u * d);
  }
  // Compares two stretches sample by sample: 1 is the same sound, 0 nothing in common, below 0 they cancel each other.
  class Likeness {
    constructor() { this.ab = this.aa = this.bb = 0; }
    push(a, b) { a.forEach((x, c) => { const y = b[c]; for (let i = 0, n = Math.min(x.length, y.length); i < n; i++) { this.ab += x[i] * y[i]; this.aa += x[i] * x[i]; this.bb += y[i] * y[i]; } }); }
    result() { const m = this.aa * this.bb; return m > 1e-20 ? clamp(this.ab / Math.sqrt(m), -0.5, 1) : 0; }
  }
  // How far to shift b so it lines up with a best: { shift, like }. b starts `max` samples earlier and ends `max` later.
  function lineUp(a, b, max) {
    const n = a[0].length, x = new Float64Array(n), y = new Float64Array(n + 2 * max);
    for (const c of a) for (let i = 0; i < n; i++) x[i] += c[i];
    for (const c of b) for (let i = 0; i < y.length; i++) y[i] += c[i];
    let xx = 1e-9, yy = 1e-9, best = { shift: 0, like: -1 };
    for (let i = 0; i < n; i++) { xx += x[i] * x[i]; yy += y[i] * y[i]; }
    for (let s = 0; s <= 2 * max; s++) {
      let xy = 0;
      for (let i = 0; i < n; i++) xy += x[i] * y[s + i];
      const like = xy / Math.sqrt(xx * Math.max(yy, 1e-9));
      if (like > best.like) best = { shift: s - max, like };
      yy += y[s + n] * y[s + n] - y[s] * y[s] || 0;
    }
    return best;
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
  // Tells notes from drums, by comparing each point's power with its neighbours in time and in frequency.
  // weigh(at, held, spread, g) sets how much of each frequency to keep (g) in one moment. All are per frequency:
  //   at(j)  power in that moment, or j moments later (from -HALF to HALF)
  //   held   what stays there over time: high for notes, low for drums
  //   spread what's next to it in pitch: low for notes, high for drums
  function weighed(N, start, total, weigh) {
    const K = N / 2 + 1, near = new Float32Array(K * MED), mags = Array.from({ length: MED }, () => new Float32Array(K));
    const specs = Array.from({ length: HALF + 1 }, () => ({ re: new Float64Array(N), im: new Float64Array(N) })), fw = new Float32Array(MED);
    const held = new Float32Array(K), spread = new Float32Array(K), g = new Float64Array(K);
    let f = 0;
    const moment = (j) => mags[(f - 1 - HALF + j + 2 * MED) % MED];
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
      const mid = moment(0), d = specs[f % (HALF + 1)], at = (k) => mid[k < 0 ? -k : k >= K ? 2 * K - 2 - k : k];
      for (let i = 0; i < MED; i++) fw[i] = at(i - HALF);
      fw.sort();
      for (let k = 0; k < K; k++) {
        if (k) swapSorted(fw, 0, at(k - HALF - 1), at(k + HALF));
        held[k] = near[k * MED + HALF]; spread[k] = fw[HALF];
      }
      weigh(moment, held, spread, g);
      for (let k = 0; k < K; k++) {
        const m = g[k];
        d.re[k] *= m; d.im[k] *= m;
        if (k && k < N / 2) { d.re[N - k] *= m; d.im[N - k] *= m; }
      }
      return d;
    }, HALF);
  }
  // keeps the notes and drops the drums
  function noteKeeper(sr, start, total) {
    const N = frameSize(sr, NOISE_SEC), lowA = 100 * N / sr, lowB = 200 * N / sr;
    return weighed(N, start, total, (at, held, spread, g) => {
      for (let k = 0; k < g.length; k++) {
        const h = held[k], p = spread[k], low = clamp((lowB - k) / (lowB - lowA), 0, 1); // bass always counts as notes
        // when in doubt it's a note: chords with notes close together look a little like drums
        const q = p * p / 16, m = (h * h + 1e-30) / (h * h + q + 1e-30);
        g[k] = m + (1 - m) * low;
      }
    });
  }

  // Lifts (or lowers) the drums and the bass line, each by its own number of dB. Neither can be told apart cleanly,
  // so a little of everything else moves along.
  const LIFT_SEC = 0.085; // longer frames, to keep low notes apart
  function lifter(sr, start, total, drums, bline, focus) {
    const N = frameSize(sr, LIFT_SEC), K = N / 2 + 1, hz = sr / N, up = dbToGain(drums) - 1, low = dbToGain(bline) - 1;
    const ramp = (a, b) => Float64Array.from({ length: K }, (_, k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp((k * hz - a) / (b - a), 0, 1)));
    const high = ramp(150, 300), bass = ramp(200, 130), k0 = Math.max(1, Math.round(35 / hz)), k1 = Math.max(k0, Math.round(117 / hz)), k2 = Math.max(k1, Math.round(164 / hz));
    const near = new Float64Array(13), kicks = new Float64Array(7); // how much of a kick there was in the last few moments
    let n = 0;
    return weighed(N, start, total, (at, held, spread, g) => {
      const x = at(0);
      let ease = 0;
      if (low || focus === "bass") {
        // A kick is a sudden jump in the lowest notes that sweeps across many of them at once; a plucked note stays
        // narrow. The bass line eases off until the kick has died away.
        const deep = (j) => { const p = at(j); let s = 1e-9; for (let k = k0; k <= k1; k++) s += p[k]; return s; };
        for (let j = 0; j < 13; j++) near[j] = deep(j - 6);
        const now = near[6];
        near.sort();
        let a = 1e-12, b = 1e-24;
        for (let k = k0; k <= k2; k++) { const r = Math.max(0, Math.sqrt(x[k]) - Math.sqrt(held[k])), q = r * r; a += q; b += q * q; }
        kicks[n++ % kicks.length] = clamp((10 * Math.log10(now / near[6]) - 1.5) / 3.5, 0, 1) * clamp(a * a / b - 3, 0, 1);
        for (const v of kicks) ease = Math.max(ease, v);
      }
      for (let k = 0; k < K; k++) {
        let m = 1;
        if (up || focus === "drums") {
          // Drums come suddenly and spread over many pitches. Low down a kick looks like a note, so there only
          // suddenness counts.
          const h = held[k], p = spread[k], r = Math.max(0, Math.sqrt(x[k]) - Math.sqrt(h)), q = r * r;
          const attack = high[k] * p / (p + h + 1e-12) + (1 - high[k]) * q / (q + h + 1e-12);
          if (focus === "drums") { g[k] = (1 + up) * attack; continue; }
          m += up * attack;
        }
        if (focus === "bass") { g[k] = (1 + low) * bass[k] * (1 - ease); continue; }
        if (low) m += low * bass[k] * (1 - ease);
        g[k] = Math.max(0, m);
      }
    });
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
  // cfg: { nr 0..100, noise (from Noise), hum Hz, drums, bline (dB), speed, pitch (semitones), bass, mid, high (dB) }, all optional
  const hasFilters = (c) => !!(c && ((c.nr && c.noise) || c.hum || c.focus || c.drums || c.bline || c.bass || c.mid || c.high));
  // the settings of a song, section or piece that need effects, as such a cfg, or null
  const EFFECTS = ["nr", "hum", "drums", "bline", "speed", "pitch", "bass", "mid", "high"];
  function effects(fx) {
    const o = {};
    for (const k of EFFECTS) if (fx && fx[k] && !(k === "speed" && fx[k] === 1)) o[k] = fx[k];
    return Object.keys(o).length ? o : null;
  }
  const hasSpeed = (c) => !!(c && ((c.speed || 1) !== 1 || c.pitch));
  const outSamples = (n, c) => (c && c.speed && c.speed !== 1 ? Math.max(1, Math.round(n / c.speed)) : n);
  // Which input to start from to get the output at `off` right: the effects need a moment to settle first.
  function chainFrom(cfg, sr, off) {
    if (!off) return 0;
    const warm = (cfg.nr && cfg.noise ? 1.5 : 0) + (cfg.hum ? 0.7 : 0) + (cfg.drums || cfg.bline || cfg.focus ? 0.7 : 0) + (hasSpeed(cfg) ? 0.6 : 0) + 0.2;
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
        if (cfg.drums || cfg.bline || cfg.focus) one.push(lifter(sr, from, n, cfg.drums || 0, cfg.bline || 0, cfg.focus));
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
  // piece: { n, off?, gain?, line?, fi?, fo?, bi?, bo?, marks?, xin?, xout?, chain?, inN?, inFrom?, pre? }
  //        n      its full length; off: where in it the audio we push starts
  //        marks  [{ at, l, r }] cut points with a short taper before (l) and after (r),
  //               or { at, until } for a silent interval with a taper on each side
  //        xin/xout  samples that overlap the piece before / after it (crossfade).
  //                  A piece's own fade (fi/fo) replaces the crossfade's curve on that side.
  //        line   volume points (see lineAt), t in samples from the start of the piece
  //        bi/bo  { n, like } blend in / out over n samples. Unlike xin and xout, this only shapes the piece itself:
  //               the one it blends with is another voice of the Mixer. A piece's own fade replaces it too.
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
          const end = m.until ?? m.at;
          if (m.at - T >= b || end + T <= a) continue;
          if (m.until != null) x.fill(0, Math.max(0, m.at - a), Math.max(0, end - a));
          if (m.l || m.until != null) for (let k = Math.max(0, m.at - b), e = Math.min(T, m.at - a); k < e; k++) x[m.at - 1 - k - a] *= k / T;
          if (m.r || m.until != null) for (let k = Math.max(0, a - end), e = Math.min(T, b - end); k < e; k++) x[end + k - a] *= k / T;
        }
        if (p.gain !== 1) for (let i = 0; i < x.length; i++) x[i] *= p.gain;
        if (p.bi && !p.cfi) for (let i = a, e = Math.min(b, p.bi.n); i < e; i++) x[i - a] *= blendGain((i + 0.5) / p.bi.n, p.bi.like);
        if (p.bo && !p.cfo) for (let i = Math.max(a, n - p.bo.n); i < b; i++) x[i - a] *= blendGain((n - i - 0.5) / p.bo.n, p.bo.like);
        if (p.cfi) for (let i = a; i < Math.min(b, p.fi); i++) x[i - a] *= p.cfi[i];
        if (p.cfo) for (let i = Math.max(a, n - p.fo); i < b; i++) x[i - a] *= p.cfo[n - 1 - i];
        if (p.xin && !p.cfi) for (let i = a; i < Math.min(b, p.xin); i++) x[i - a] *= Math.sin((Math.PI / 2) * (i + 0.5) / p.xin);
        if (p.xout && !p.cfo) for (let i = Math.max(a, n - p.xout); i < b; i++) x[i - a] *= Math.cos((Math.PI / 2) * (i - (n - p.xout) + 0.5) / p.xout);
      }
      if (p.line && p.line.length) rideLine(ch, a, b, p.line);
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

  // Plays any number of pieces at once, each through an Engine of its own, and adds them up. Always two channels.
  // cfg:   as for Engine. Its fades and the limiter work on the whole mix.
  // piece: as for Engine, plus at: where in the mix it starts
  // Push what each piece needs up to some point in the mix, then take() everything before that point.
  class Mixer {
    constructor(cfg) {
      this.sr = cfg.sr;
      this.end = new Engine({ ...cfg, nch: 2 });
      this.o = cfg.from || 0;
      this.bus = [new Float64Array(131072), new Float64Array(131072)]; // the mix from position o on
      this.voices = new Map();
    }
    begin(k, piece) {
      const e = new Engine({ sr: this.sr, nch: 2, total: piece.n, from: piece.off || 0 });
      e.begin(piece);
      this.voices.set(k, { e, at: piece.at });
    }
    // the next stretch of piece k; returns how far into the mix that piece is ready
    push(k, ch) {
      const v = this.voices.get(k), out = v.e.push(ch), pos = v.at + v.e.pos, n = out[0].length, need = pos - this.o;
      if (need > this.bus[0].length) this.bus = this.bus.map((x) => { const y = new Float64Array(need * 2); y.set(x); return y; });
      const from = pos - n - this.o;
      this.bus.forEach((y, c) => { const x = out[c]; for (let i = Math.max(0, -from); i < n; i++) y[from + i] += x[i]; });
      return pos;
    }
    take(to) {
      const n = Math.max(0, to - this.o);
      if (n > this.bus[0].length) this.bus = this.bus.map((x) => { const y = new Float64Array(n); y.set(x); return y; });
      const out = this.bus.map((x) => { const y = new Float32Array(x.subarray(0, n)); x.copyWithin(0, n); x.fill(0, x.length - n); return y; });
      this.o += n;
      return this.end.emit(out);
    }
    finish() { return this.end.finish(); }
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

  /* --------------------------------------------------------------- beats */
  const BANDS = 16, LOOK = BANDS + 12;
  const EARLY = 0.008; // a beat is put just before its hit, so that a cut there keeps the whole hit
  // Finds the beat. Push a recording, or a stretch of one, from its start. result() gives
  //   bpm, beats   tempo and times in seconds; no beats where nothing steady can be heard
  //   looks        what each beat sounds like: LOOK numbers per beat, BANDS of loudness (low to high) and the 12 notes
  //   step, steps  the same for every `step` seconds, for music without a beat
  class Beats {
    constructor(sr) {
      this.d = Math.max(1, Math.round(sr / 24000)); // the rhythm doesn't need the very high sounds
      this.r = sr / this.d;
      this.N = 1024; this.M = 4096; // short frames for the rhythm, long ones to tell notes apart
      this.o = -this.M / 2; this.end = 0; // the audio kept in x: from o up to end
      this.x = new Float32Array(1 << 17);
      this.acc = 0; this.left = 0;
      this.f = 0; this.g = 0; // next short frame (every 10 ms), next long one (every 100 ms)
      this.jumps = []; this.last = [new Float32Array(BANDS), new Float32Array(BANDS)];
      this.loud = []; this.notes = [];
      const map = (N, fn) => Int8Array.from({ length: N / 2 }, (_, k) => fn(k * this.r / N));
      this.band = map(this.N, (f) => (f >= 40 && f < 9000 ? Math.floor(BANDS * Math.log(f / 40) / Math.log(225)) : -1));
      this.note = map(this.M, (f) => (f > 100 && f < 2000 ? (((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12) : -1));
    }
    push(ch) {
      const { d } = this, l = ch[0], r = ch[1] || l, n = l.length, scale = 1 / (2 * d);
      let { x, acc, left, end } = this;
      const need = end + Math.ceil(n / d) + 1 - this.o;
      if (need > x.length) { x = new Float32Array(need * 2); x.set(this.x.subarray(0, end - this.o)); this.x = x; }
      for (let i = 0; i < n; i++) { acc += l[i] + r[i]; if (++left === d) { x[end++ - this.o] = acc * scale; acc = 0; left = 0; } }
      Object.assign(this, { acc, left, end });
      this.run();
    }
    // two frames go through one transform; `put` gets the power of both at each frequency
    pair(N, c0, c1, put) {
      const win = hann(N), re = new Float64Array(N), im = new Float64Array(N), a = c0 - N / 2 - this.o, b = c1 - N / 2 - this.o, { x } = this;
      for (let i = 0; i < N; i++) { re[i] = x[a + i] * win[i]; im[i] = x[b + i] * win[i]; }
      getFFT(N)(re, im);
      for (let k = 1; k < N / 2; k++) { const j = N - k, p = re[k] + re[j], q = im[k] - im[j], s = im[k] + im[j], t = re[j] - re[k]; put(k, (p * p + q * q) / 4, (s * s + t * t) / 4); }
    }
    run() {
      const { r, N, M, band, note } = this, at = (f) => Math.round(f * r / 100), mid = (g) => Math.round((g + 0.5) * r / 10);
      while (at(this.f + 1) + N / 2 <= this.end) {
        const e = [new Float32Array(BANDS), new Float32Array(BANDS)];
        this.pair(N, at(this.f), at(this.f + 1), (k, p, q) => { const b = band[k]; if (b >= 0) { e[0][b] += p; e[1][b] += q; } });
        for (const y of e) {
          let up = 0;
          for (let b = 0; b < BANDS; b++) { y[b] = Math.log10(1 + 100 * y[b]); up += Math.max(0, y[b] - this.last[0][b]); }
          this.jumps.push(this.f < 2 ? 0 : up);
          this.last = [this.last[1], y];
          this.f++;
        }
        this.loud.push(e[0].map((v, b) => (v + e[1][b]) / 2)); // every 20 ms
      }
      while (mid(this.g + 1) + M / 2 <= this.end) {
        const c = [new Float32Array(12), new Float32Array(12)];
        this.pair(M, mid(this.g), mid(this.g + 1), (k, p, q) => { const n = note[k]; if (n >= 0) { c[0][n] += Math.sqrt(p); c[1][n] += Math.sqrt(q); } });
        this.notes.push(c[0], c[1]);
        this.g += 2;
      }
      const keep = Math.min(at(this.f) - N / 2, mid(this.g) - M / 2) - this.o;
      if (keep > 65536) { this.x.copyWithin(0, keep, this.end - this.o); this.o += keep; }
    }
    // the average look from a to b, in seconds
    look(a, b, out, o) {
      const n = this.loud.length, i0 = clamp(Math.round(a * 50), 0, n - 1), i1 = clamp(Math.round(b * 50), i0 + 1, n);
      for (let i = i0; i < i1; i++) for (let k = 0; k < BANDS; k++) out[o + k] += this.loud[i][k] / (i1 - i0);
      const m = this.notes.length, j0 = clamp(Math.floor(a * 10), 0, m - 1), j1 = clamp(Math.ceil(b * 10), j0 + 1, m);
      for (let j = j0; j < j1; j++) { const w = Math.max(0.01, Math.min(b * 10, j + 1) - Math.max(a * 10, j)); for (let k = 0; k < 12; k++) out[o + BANDS + k] += this.notes[j][k] * w; }
    }
    result() {
      const secs = this.end / this.r;
      this.push([new Float32Array(this.M * this.d)]); // silence, to get the last frames through
      const step = 0.1, count = Math.max(1, Math.floor(secs / step)), steps = new Float32Array(count * LOOK);
      for (let i = 0; i < count; i++) this.look(i * step, (i + 1) * step, steps, i * LOOK);
      const { bpm, beats } = this.track(Math.min(this.jumps.length, Math.ceil(secs * 100))), looks = new Float32Array(beats.length * LOOK);
      for (let i = 0; i < beats.length; i++) this.look(beats[i], i + 1 < beats.length ? Math.min(beats[i + 1], beats[i] + 1.2) : Math.min(secs, beats[i] + (bpm ? 60 / bpm : 0.5)), looks, i * LOOK);
      return { bpm, beats, looks, step, steps };
    }
    track(n) {
      const none = { bpm: 0, beats: new Float64Array(0) };
      if (n < 400) return none;
      // sudden jumps only, brought to an even level so a quiet verse counts as much as a loud chorus
      const sum = (v, w) => { const s = new Float64Array(n + 1); for (let i = 0; i < n; i++) s[i + 1] = s[i] + v[i]; return (i) => { const a = Math.max(0, i - w), b = Math.min(n, i + w); return (s[b] - s[a]) / (b - a); }; };
      const mean = sum(this.jumps, 50), y = new Float64Array(n), x = new Float64Array(n);
      for (let i = 0; i < n; i++) y[i] = Math.max(0, this.jumps[i] - mean(i));
      let all = 0;
      for (let i = 0; i < n; i++) { x[i] = y[i] * y[i]; all += x[i] / n; }
      if (!(all > 0)) return none;
      // (the faint ripple of a held chord is no rhythm: jumps under FAINT count for less and less)
      const FAINT = 0.5, near = sum(x, 400), lev = Float64Array.from({ length: n }, (_, i) => Math.sqrt(near(i) + 0.02 * all + FAINT * FAINT));
      for (let i = 0; i < n; i++) x[i] = y[i] / lev[i];

      // How well each beat length fits, in windows of 10 s: how much the sound repeats after 1, 2, 3... beats.
      const W = 1024, S = 256, J = 241, len = Float64Array.from({ length: J }, (_, j) => 30 * Math.exp(j * 0.005)), many = [[1, 1], [2, 0.7], [3, 0.4], [4, 0.5], [6, 0.25], [8, 0.25]];
      // most music sits around 115 beats a minute: that decides between a tempo and its double or half
      const usual = len.map((l) => Math.exp(-0.5 * (Math.log2(6000 / l / 115) / 0.7) ** 2));
      const wins = Math.max(1, Math.ceil((n - W) / S) + 1), fit = [], fft = getFFT(2 * W), re = new Float64Array(2 * W), im = new Float64Array(2 * W);
      for (let w = 0; w < wins; w++) {
        const a = Math.max(0, Math.min(w * S, n - W)), m = Math.min(W, n - a);
        let avg = 0;
        for (let i = 0; i < m; i++) avg += x[a + i] / m;
        re.fill(0); im.fill(0);
        for (let i = 0; i < m; i++) re[i] = x[a + i] - avg;
        fft(re, im);
        for (let i = 0; i < 2 * W; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
        fft(re, im);
        const f = new Float32Array(J), whole = re[0] + 0.2 * m * 2 * W;
        for (let j = 0; j < J; j++) {
          let s = 0, t = 0;
          for (const [k, v] of many) {
            const l = k * len[j], i = Math.floor(l);
            if (l > 0.7 * m) break;
            s += v * (re[i] + (re[i + 1] - re[i]) * (l - i)) / whole * m / (m - l);
            t += v;
          }
          f[j] = t ? s / t : 0;
        }
        fit.push(f);
      }
      // the best beat length for each window, changing as little as possible from one to the next
      const from = [];
      let score = fit[0].map((v, j) => v * usual[j]);
      for (let w = 1; w < wins; w++) {
        let top = 0;
        for (let j = 1; j < J; j++) if (score[j] > score[top]) top = j;
        const next = new Float32Array(J), back = new Int16Array(J);
        for (let j = 0; j < J; j++) {
          let b = score[top] - 0.3, k = top;
          for (let q = Math.max(0, j - 6), e = Math.min(J - 1, j + 6); q <= e; q++) { const v = score[q] - 0.01 * Math.abs(q - j); if (v > b) { b = v; k = q; } }
          next[j] = b + fit[w][j] * usual[j]; back[j] = k;
        }
        score = next; from.push(back);
      }
      let j = 0;
      for (let q = 1; q < J; q++) if (score[q] > score[j]) j = q;
      const path = new Int16Array(wins);
      for (let w = wins - 1; w >= 0; w--) { path[w] = j; if (w) j = from[w - 1][j]; }
      const sure = Float32Array.from(path, (q, w) => fit[w][q]);

      // Walk through the jumps, landing on strong ones about one beat apart.
      const winAt = (i) => clamp((i - W / 2) / S, 0, wins - 1);
      const beatLen = (i) => { const p = winAt(i), w = Math.floor(p), v = Math.min(wins - 1, w + 1), a = path[w], b = path[v]; return Math.abs(a - b) > 8 ? len[path[Math.round(p)]] : 30 * Math.exp(0.005 * (a + (b - a) * (p - w))); };
      const best = new Float64Array(n), prev = new Int32Array(n).fill(-1), ln = Float64Array.from({ length: 256 }, (_, i) => Math.log(i));
      for (let i = 0; i < n; i++) {
        const l = beatLen(i), a = Math.max(0, i - Math.round(2 * l)), lnl = Math.log(l);
        let m = 0, k = -1;
        for (let q = i - Math.round(l / 2); q >= a; q--) { const c = ln[i - q] - lnl, v = best[q] - 100 * c * c; if (v > m) { m = v; k = q; } }
        best[i] = x[i] + m; prev[i] = k;
      }
      let e = n - 1;
      for (let i = Math.max(0, n - Math.round(1.5 * beatLen(n - 1))); i < n; i++) if (best[i] > best[e]) e = i;
      const at = [];
      for (let i = e; i >= 0; i = prev[i]) at.push(i);
      at.reverse();
      // only where there really is a steady beat
      const steady = (i) => { const p = Math.round(winAt(i)); return Math.max(sure[p], sure[Math.max(0, p - 1)], sure[Math.min(wins - 1, p + 1)]) > 0.2; };
      const kept = at.filter(steady);
      if (kept.length < 8) return none;
      // A break without drums keeps its beats when the same beat goes on after it, still in step. Right next to the
      // break some beats are only guessed, without a hit of their own: those don't count.
      const hit = (i) => { let m = 0; for (let j = Math.max(0, i - 3); j < Math.min(n, i + 4); j++) m = Math.max(m, y[j]); return m; };
      const usualHit = kept.map(hit).sort((a, b) => a - b)[kept.length >> 1];
      const real = (k, d) => { let c = 0; while (c < 8 && kept[k] != null && hit(kept[k]) < 0.4 * usualHit) { k += d; c++; } return k; };
      const pace = (k, d) => { const g = []; for (let i = k; g.length < 16 && kept[i + d] != null && Math.abs(kept[i + d] - kept[i]) < 120; i += d) g.push(Math.abs(kept[i + d] - kept[i])); return g.length > 7 ? g.reduce((a, v) => a + v, 0) / g.length : 0; };
      for (let k = kept.length - 1; k > 0; k--) {
        if (kept[k] - kept[k - 1] < 120) continue;
        const p = real(k - 1, -1), q = real(k, 1), gap = kept[q] - kept[p], a = pace(p, -1), b = pace(q, 1), l = (a + b) / 2, m = Math.round(gap / l);
        if (a && b && gap < 2400 && Math.abs(a / b - 1) < 0.02 && Math.abs(gap / l - m) < 0.2) kept.splice(p + 1, q - p - 1, ...Array.from({ length: m - 1 }, (_, i) => kept[p] + gap * (i + 1) / m));
      }
      const gaps = kept.slice(1).map((v, i) => v - kept[i]).sort((a, b) => a - b), mid = gaps[gaps.length >> 1], even = gaps.filter((g) => Math.abs(g / mid - 1) < 0.1);
      return { bpm: 6000 * even.length / even.reduce((a, v) => a + v, 0), beats: Float64Array.from(kept, (i) => Math.max(0, i / 100 - EARLY)), sure };
    }
  }

  // dB to add so something this loud reaches the target. Near-silence is left alone.
  function matchDb(lufs) {
    if (!(lufs > -60)) return 0;
    return clamp(TARGET_LUFS - lufs, -30, 24);
  }

  return { CEILING_DB, TARGET_LUFS, FLAT, BANDS, LOOK, dbToGain, fadeCurve, lineGain, lineHeight, lineAt, blendGain, Likeness, lineUp, Limiter, Engine, Mixer, layout, Meter, Beats, matchDb, Noise, quietSpots, noiseFloor, EFFECTS, effects, hasFilters, hasSpeed, outSamples, chainFrom, getFFT };
});
