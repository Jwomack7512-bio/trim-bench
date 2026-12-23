/* Trim Bench — FLAC and M4A files.
   FLAC: full quality, 16-bit, encoded here (in a background worker when possible).
   M4A:  AAC from the browser's own encoder, wrapped in a small MP4 file.
   seg = { sampleRate, length, channels: [Float32Array, ...] } */
(function (root, factory) {
  "use strict";
  const api = factory();

  const WORKER_SRC = `
self.onmessage = (ev) => {
  const m = ev.data;
  if (m === "init") { self.postMessage({ type: "ready" }); return; }
  try {
    const parts = F.flac(m.seg, m.tags, (p) => self.postMessage({ type: "progress", p }));
    self.postMessage({ type: "done", parts }, parts.map((x) => x.buffer));
  } catch (e) { self.postMessage({ type: "error", error: String((e && e.message) || e) }); }
};`;

  // Same shape as TBEncode.mp3Worker: resolves to { encode, terminate }, or null when workers can't be used.
  api.flacWorker = () => new Promise((resolve) => {
    let w;
    try { w = new Worker(URL.createObjectURL(new Blob(["const F = (", factory.toString(), ")();\n", WORKER_SRC], { type: "text/javascript" }))); }
    catch (e) { resolve(null); return; }
    const timer = setTimeout(() => { w.terminate(); resolve(null); }, 15000);
    w.onerror = () => { clearTimeout(timer); w.terminate(); resolve(null); };
    w.onmessage = () => {
      clearTimeout(timer);
      let pending = null;
      resolve({
        encode(seg, tags, onProgress) {
          return new Promise((res, rej) => {
            pending = rej;
            w.onerror = (ev) => rej(new Error(ev.message || "the FLAC encoder crashed"));
            w.onmessage = (ev) => {
              const d = ev.data;
              if (d.type === "progress") { if (onProgress) onProgress(d.p); }
              else if (d.type === "done") { if (onProgress) onProgress(1); res(new Blob(d.parts, { type: "audio/flac" })); }
              else rej(new Error(d.error));
            };
            const channels = seg.channels.slice(0, 2);
            w.postMessage({ seg: { sampleRate: seg.sampleRate, length: seg.length, channels }, tags }, channels.map((c) => c.buffer));
          });
        },
        terminate() { w.terminate(); if (pending) pending(new Error("cancelled")); pending = null; },
      });
    };
    w.postMessage("init");
  });

  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TBFormats = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";
  const utf8 = (s) => new TextEncoder().encode(String(s));
  // the same rounding as the WAV export, so a FLAC and a WAV of a song hold identical audio
  function to16(src) {
    const out = new Int32Array(src.length);
    for (let i = 0; i < src.length; i++) { let s = src[i]; s = s < -1 ? -1 : s > 1 ? 1 : s; out[i] = s < 0 ? s * 0x8000 : s * 0x7FFF; }
    return out;
  }

  /* ---------------------------------------------------------------- MD5 */
  // FLAC files carry an MD5 of their audio so players can verify them.
  function md5(bytes) {
    const K = new Int32Array(64), R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    const M = new Int32Array(16);
    const block = (u8, o) => {
      for (let i = 0; i < 16; i++) M[i] = u8[o + i * 4] | (u8[o + i * 4 + 1] << 8) | (u8[o + i * 4 + 2] << 16) | (u8[o + i * 4 + 3] << 24);
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
        else { f = c ^ (b | ~d); g = (7 * i) & 15; }
        f = (f + a + K[i] + M[g]) | 0;
        a = d; d = c; c = b;
        const r = R[((i >> 4) << 2) | (i & 3)];
        b = (b + ((f << r) | (f >>> (32 - r)))) | 0;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    };
    const n = bytes.length, full = n - (n % 64);
    for (let o = 0; o < full; o += 64) block(bytes, o);
    const rest = n - full, tail = new Uint8Array(rest < 56 ? 64 : 128), dv = new DataView(tail.buffer);
    tail.set(bytes.subarray(full));
    tail[rest] = 0x80;
    dv.setUint32(tail.length - 8, (n * 8) >>> 0, true);
    dv.setUint32(tail.length - 4, Math.floor(n / 536870912), true);
    for (let o = 0; o < tail.length; o += 64) block(tail, o);
    const out = new Uint8Array(16), od = new DataView(out.buffer);
    [a0, b0, c0, d0].forEach((v, i) => od.setInt32(i * 4, v, true));
    return out;
  }

  /* --------------------------------------------------------------- FLAC */
  const BLOCK = 4096, MAX_LPC = 8, PREC = 14;
  const CRC8 = new Uint8Array(256), CRC16 = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let a = i, b = i << 8;
    for (let k = 0; k < 8; k++) { a = a & 0x80 ? (a << 1) ^ 0x07 : a << 1; b = b & 0x8000 ? (b << 1) ^ 0x8005 : b << 1; }
    CRC8[i] = a; CRC16[i] = b;
  }

  class Bits {
    constructor(size) { this.u8 = new Uint8Array(size); this.n = 0; this.acc = 0; this.k = 0; }
    room(bytes) { if (this.n + bytes > this.u8.length) { const u = new Uint8Array(Math.max(this.u8.length * 2, this.n + bytes)); u.set(this.u8); this.u8 = u; } }
    put(v, bits) { // up to 24 bits at a time
      if (bits > 24) { this.put(Math.floor(v / 16777216) & (Math.pow(2, bits - 24) - 1), bits - 24); bits = 24; }
      this.acc = (this.acc << bits) | (v & ((1 << bits) - 1));
      this.k += bits;
      while (this.k >= 8) { this.k -= 8; this.u8[this.n++] = (this.acc >>> this.k) & 255; }
      this.acc &= (1 << this.k) - 1;
    }
    zeros(n) { while (n > 16) { this.put(0, 16); n -= 16; } if (n) this.put(0, n); }
    align() { if (this.k) this.put(0, 8 - this.k); }
  }

  const WIN = new Map();
  function windowOf(n) {
    if (!WIN.has(n)) { const w = new Float64Array(n), m = (n - 1) / 2; for (let i = 0; i < n; i++) { const x = (i - m) / (m + 1); w[i] = 1 - x * x; } WIN.set(n, w); }
    return WIN.get(n);
  }

  // Best way to split the prediction errors into groups with their own Rice parameter.
  function riceplan(res, order, n) {
    let maxP = 0;
    while (maxP < 6 && n % (1 << (maxP + 1)) === 0 && (n >> (maxP + 1)) > order) maxP++;
    let sums = new Float64Array(1 << maxP);
    const len = n >> maxP;
    for (let i = order; i < n; i++) { const v = res[i]; sums[Math.floor(i / len)] += v < 0 ? -2 * v - 1 : 2 * v; }
    let best = null;
    for (let p = maxP; p >= 0; p--) {
      const parts = 1 << p, size = n >> p, ks = new Uint8Array(parts);
      let bits = 6;
      for (let q = 0; q < parts; q++) {
        const cnt = size - (q ? 0 : order);
        let k = 0, cost = Infinity;
        const mean = cnt ? sums[q] / cnt : 0;
        for (let t = Math.max(0, Math.floor(Math.log2(mean + 1)) - 1), e = Math.min(14, t + 3), j = Math.min(t, 14); j <= e; j++) {
          const c = cnt * (j + 1) + sums[q] / Math.pow(2, j) - (cnt * (j ? 0.5 : 0));
          if (c < cost) { cost = c; k = j; }
        }
        ks[q] = k;
        bits += 4 + cost;
      }
      if (!best || bits < best.bits) best = { p, ks, bits };
      if (p) { const s2 = new Float64Array(parts >> 1); for (let q = 0; q < parts; q++) s2[q >> 1] += sums[q]; sums = s2; }
    }
    return best;
  }

  // Roughly how many bits a sample of this channel needs
  function rough(x) {
    let s = 0;
    for (let i = 2; i < x.length; i++) { const v = x[i] - 2 * x[i - 1] + x[i - 2]; s += v < 0 ? -v : v; }
    return Math.log2(1 + s / Math.max(1, x.length));
  }

  // Pick the predictor that leaves the smallest errors for one channel of one block.
  function planChannel(x, n, bps) {
    let same = true;
    for (let i = 1; i < n; i++) if (x[i] !== x[0]) { same = false; break; }
    if (same) return { type: "const", bits: 8 + bps, x, bps };
    let best = { type: "verbatim", bits: 8 + n * bps, x, bps };
    // fixed predictors, orders 0-4
    let r = Float64Array.from(x.subarray(0, n)), pick = null;
    for (let o = 0; o <= 4 && o < n; o++) {
      if (o) { const q = new Float64Array(n); for (let i = o; i < n; i++) q[i] = r[i] - r[i - 1]; r = q; }
      let s = 0;
      for (let i = 4; i < n; i++) s += Math.abs(r[i]);
      if (!pick || s < pick.s) pick = { s, o, r };
    }
    const fr = riceplan(pick.r, pick.o, n), fbits = 8 + pick.o * bps + fr.bits;
    if (fbits < best.bits) best = { type: "fixed", order: pick.o, res: pick.r, rice: fr, bits: fbits, x, bps };
    // linear prediction
    if (n > 64) {
      const w = windowOf(n), y = new Float64Array(n), ac = new Float64Array(MAX_LPC + 1);
      for (let i = 0; i < n; i++) y[i] = x[i] * w[i];
      for (let l = 0; l <= MAX_LPC; l++) { let s = 0; for (let i = l; i < n; i++) s += y[i] * y[i - l]; ac[l] = s; }
      if (ac[0] > 0) {
        let a = new Float64Array(MAX_LPC), err = ac[0];
        let order = 0;
        for (let i = 0; i < MAX_LPC; i++) {
          let k = ac[i + 1];
          for (let j = 0; j < i; j++) k -= a[j] * ac[i - j];
          k /= err;
          if (!isFinite(k) || Math.abs(k) >= 1) break;
          const b = a.slice();
          b[i] = k;
          for (let j = 0; j < i; j++) b[j] = a[j] - k * a[i - 1 - j];
          a = b; err *= 1 - k * k; order = i + 1;
          if (err <= 0) break;
        }
        let top = 0;
        for (let j = 0; j < order; j++) top = Math.max(top, Math.abs(a[j]));
        if (order && top > 0) {
          const shift = Math.max(0, Math.min(15, PREC - 2 - Math.floor(Math.log2(top)))), sc = Math.pow(2, shift), lim = Math.pow(2, PREC - 1);
          const q = new Int32Array(order);
          let carry = 0;
          for (let j = 0; j < order; j++) { const v = a[j] * sc + carry; q[j] = Math.max(-lim, Math.min(lim - 1, Math.round(v))); carry = v - q[j]; }
          const res = new Float64Array(n);
          let ok = true;
          for (let i = order; i < n; i++) {
            let s = 0;
            for (let j = 0; j < order; j++) s += q[j] * x[i - 1 - j];
            const v = x[i] - Math.floor(s / sc);
            if (v > 1073741823 || v < -1073741824) { ok = false; break; }
            res[i] = v;
          }
          if (ok) {
            const rp = riceplan(res, order, n), bits = 8 + order * bps + 9 + order * PREC + rp.bits;
            if (bits < best.bits) best = { type: "lpc", order, res, rice: rp, bits, x, bps, q, shift };
          }
        }
      }
    }
    return best;
  }

  function writeChannel(b, c, n) {
    const { x, bps } = c;
    if (c.type === "const") { b.put(0, 8); b.put(x[0], bps); return; }
    if (c.type === "verbatim") { b.put(1 << 1, 8); for (let i = 0; i < n; i++) b.put(x[i], bps); return; }
    b.put((c.type === "fixed" ? 8 | c.order : 32 | (c.order - 1)) << 1, 8);
    for (let i = 0; i < c.order; i++) b.put(x[i], bps);
    if (c.type === "lpc") { b.put(PREC - 1, 4); b.put(c.shift, 5); for (const q of c.q) b.put(q, PREC); }
    b.put(0, 2); b.put(c.rice.p, 4);
    const parts = 1 << c.rice.p, size = n >> c.rice.p;
    let i = c.order;
    for (let q = 0; q < parts; q++) {
      const k = c.rice.ks[q], e = (q + 1) * size;
      b.put(k, 4);
      for (; i < e; i++) {
        const v = c.res[i], u = v < 0 ? -2 * v - 1 : 2 * v, hi = Math.floor(u / Math.pow(2, k));
        b.zeros(hi);
        b.put((1 << k) | (u & ((1 << k) - 1)), k + 1);
      }
      if (b.n > b.u8.length - 65536) b.room(1 << 20);
    }
  }

  const RATE = { 88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7, 32000: 8, 44100: 9, 48000: 10, 96000: 11 };

  // Returns the file as a list of byte arrays.
  function flac(seg, tags, onProgress) {
    const nch = Math.min(2, seg.channels.length), n = seg.length, sr = seg.sampleRate;
    const ch = seg.channels.slice(0, nch).map(to16);
    const pcm = new Int16Array(n * nch);
    for (let c = 0; c < nch; c++) for (let i = 0, j = c, x = ch[c]; i < n; i++, j += nch) pcm[j] = x[i];
    const sum = md5(new Uint8Array(pcm.buffer));
    const out = [];
    let minF = 0xFFFFFF, maxF = 0, last = 0;
    for (let o = 0, f = 0; o < n; o += BLOCK, f++) {
      const len = Math.min(BLOCK, n - o), b = new Bits(len * nch * 2 + 200000);
      let subs, assign;
      if (nch === 1) { subs = [planChannel(ch[0].subarray(o, o + len), len, 16)]; assign = 0; }
      else {
        const L = ch[0].subarray(o, o + len), R = ch[1].subarray(o, o + len), M = new Int32Array(len), D = new Int32Array(len);
        for (let i = 0; i < len; i++) { M[i] = (L[i] + R[i]) >> 1; D[i] = L[i] - R[i]; }
        // guess which pair of channels packs smallest from a quick look, then plan only those two
        const l = rough(L), r = rough(R), m = rough(M), d = rough(D);
        const [x, y, code] = [[L, R, 1, l + r], [L, D, 8, l + d], [D, R, 9, d + r], [M, D, 10, m + d]].reduce((p, q) => (q[3] < p[3] ? q : p));
        subs = [planChannel(x, len, x === D ? 17 : 16), planChannel(y, len, y === D ? 17 : 16)]; assign = code;
      }
      b.put(0xFFF8, 16);
      b.put(len === BLOCK ? 12 : 7, 4); b.put(RATE[sr] || 0, 4);
      b.put(assign, 4); b.put(4, 3); b.put(0, 1);
      // frame number, UTF-8 style
      if (f < 0x80) b.put(f, 8);
      else if (f < 0x800) { b.put(0xC0 | (f >> 6), 8); b.put(0x80 | (f & 63), 8); }
      else if (f < 0x10000) { b.put(0xE0 | (f >> 12), 8); b.put(0x80 | ((f >> 6) & 63), 8); b.put(0x80 | (f & 63), 8); }
      else { b.put(0xF0 | (f >> 18), 8); b.put(0x80 | ((f >> 12) & 63), 8); b.put(0x80 | ((f >> 6) & 63), 8); b.put(0x80 | (f & 63), 8); }
      if (len !== BLOCK) b.put(len - 1, 16);
      let c8 = 0;
      for (let i = 0; i < b.n; i++) c8 = CRC8[c8 ^ b.u8[i]];
      b.put(c8, 8);
      for (const s of subs) writeChannel(b, s, len);
      b.align();
      let c16 = 0;
      for (let i = 0; i < b.n; i++) c16 = ((c16 << 8) & 0xFFFF) ^ CRC16[(c16 >> 8) ^ b.u8[i]];
      b.put(c16, 16);
      out.push(b.u8.slice(0, b.n));
      minF = Math.min(minF, b.n); maxF = Math.max(maxF, b.n);
      if (onProgress && o - last > sr * 4) { last = o; onProgress(o / n); }
    }
    const info = new Bits(64);
    info.put(BLOCK, 16); info.put(BLOCK, 16); info.put(n ? minF : 0, 24); info.put(maxF, 24);
    info.put(sr, 20); info.put(nch - 1, 3); info.put(15, 5);
    info.put(Math.floor(n / 4294967296), 4); info.put(Math.floor(n / 65536) & 0xFFFF, 16); info.put(n & 0xFFFF, 16);
    const stream = new Uint8Array(34);
    stream.set(info.u8.subarray(0, 18)); stream.set(sum, 18);
    const t = tags || {};
    const list = [["TITLE", t.title], ["ARTIST", t.artist], ["ALBUM", t.album], ["DATE", t.year], ["TRACKNUMBER", t.track], ["TRACKTOTAL", t.track ? t.total : ""], ["ENCODER", "Trim Bench"]]
      .filter(([, v]) => v).map(([k, v]) => utf8(k + "=" + v));
    const vendor = utf8("Trim Bench"), vc = new Uint8Array(8 + vendor.length + list.reduce((a, x) => a + 4 + x.length, 0)), dv = new DataView(vc.buffer);
    let p = 0;
    dv.setUint32(p, vendor.length, true); vc.set(vendor, 4); p = 4 + vendor.length;
    dv.setUint32(p, list.length, true); p += 4;
    for (const x of list) { dv.setUint32(p, x.length, true); vc.set(x, p + 4); p += 4 + x.length; }
    const head = new Uint8Array(4 + 4 + 34 + 4 + vc.length);
    head.set([0x66, 0x4C, 0x61, 0x43, 0, 0, 0, 34]); // "fLaC", then the stream info block
    head.set(stream, 8);
    head.set([0x84, vc.length >> 16, (vc.length >> 8) & 255, vc.length & 255], 42); // tags, last block
    head.set(vc, 46);
    return [head, ...out];
  }

  /* ---------------------------------------------------------------- M4A */
  const bytes = (...xs) => {
    const list = xs.map((x) => (typeof x === "string" ? Uint8Array.from(x, (c) => c.charCodeAt(0)) : typeof x === "number" ? u32(x) : x instanceof Uint8Array ? x : Uint8Array.from(x)));
    const o = new Uint8Array(list.reduce((a, x) => a + x.length, 0));
    let p = 0;
    for (const x of list) { o.set(x, p); p += x.length; }
    return o;
  };
  function u32(v) { return Uint8Array.of((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); }
  const u16 = (v) => Uint8Array.of((v >> 8) & 255, v & 255);
  const box = (type, ...xs) => { const b = bytes(...xs); return bytes(b.length + 8, type, b); };
  const MATRIX = bytes(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

  // frames: encoded AAC frames; samples: real length; prime: silent samples to skip at the start
  function mp4(frames, o) {
    const total = frames.length * 1024, len = o.samples, sr = o.sampleRate;
    const desc = (tag, body) => bytes([tag, 0x80, 0x80, 0x80, body.length], body);
    const esds = box("esds", 0, desc(3, bytes([0, 1, 0], desc(4, bytes([0x40, 0x15, 0, 0, 0], u32(o.bitrate), u32(o.bitrate), desc(5, o.config))), desc(6, [2]))));
    const mp4a = box("mp4a", [0, 0, 0, 0, 0, 0], u16(1), 0, 0, u16(o.channels), u16(16), 0, u16(sr), u16(0), esds);
    const sizes = new Uint8Array(frames.length * 4), sd = new DataView(sizes.buffer);
    frames.forEach((f, i) => sd.setUint32(i * 4, f.length));
    const t = o.tags || {};
    const item = (name, kind, data) => box(name, box("data", kind, 0, data));
    const ilst = [["\u00a9nam", t.title], ["\u00a9ART", t.artist], ["\u00a9alb", t.album], ["\u00a9day", t.year], ["\u00a9too", "Trim Bench"]]
      .filter(([, v]) => v).map(([k, v]) => item(k, 1, utf8(v)));
    if (t.track) ilst.push(item("trkn", 0, bytes(u16(0), u16(t.track), u16(t.total || 0), u16(0))));
    const meta = box("meta", 0, box("hdlr", 0, 0, "mdir", "appl", 0, 0, [0]), box("ilst", ...ilst));
    const ftyp = box("ftyp", "M4A ", 0x200, "M4A ", "mp42", "isom");
    const moov = (at) => box("moov",
      box("mvhd", 0, 0, 0, sr, len, 0x10000, u16(0x100), u16(0), 0, 0, MATRIX, 0, 0, 0, 0, 0, 0, 2),
      box("trak",
        box("tkhd", 7, 0, 0, 1, 0, len, 0, 0, u16(0), u16(0), u16(0x100), u16(0), MATRIX, 0, 0),
        box("edts", box("elst", 0, 1, len, o.prime, 0x10000)), // where the real audio starts
        box("mdia",
          box("mdhd", 0, 0, 0, sr, total, u16(0x55C4), u16(0)),
          box("hdlr", 0, 0, "soun", 0, 0, 0, "SoundHandler\0"),
          box("minf", box("smhd", 0, 0), box("dinf", box("dref", 0, 1, box("url ", 1))),
            box("stbl", box("stsd", 0, 1, mp4a), box("stts", 0, 1, frames.length, 1024), box("stsc", 0, 1, 1, frames.length, 1),
              box("stsz", 0, 0, frames.length, sizes), box("stco", 0, 1, at))))),
      box("udta", meta));
    const at = ftyp.length + moov(0).length + 8, size = frames.reduce((a, f) => a + f.length, 8);
    return [ftyp, moov(at), u32(size), bytes("mdat"), ...frames];
  }

  const AAC = "mp4a.40.2";
  // Can this browser make M4A files?
  async function m4aSupported() {
    try {
      return typeof AudioEncoder === "function" &&
        (await AudioEncoder.isConfigSupported({ codec: AAC, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })).supported === true;
    } catch (e) { return false; }
  }

  async function m4a(seg, kbps, tags, onProgress, isCancelled) {
    // the encoder only takes 44.1 and 48 kHz
    if (seg.sampleRate !== 48000 && seg.sampleRate !== 44100) {
      const oc = new OfflineAudioContext(seg.channels.length, Math.max(1, Math.round(seg.length * 48000 / seg.sampleRate)), 48000);
      const ab = oc.createBuffer(seg.channels.length, seg.length, seg.sampleRate), node = oc.createBufferSource();
      seg.channels.forEach((c, i) => ab.copyToChannel(c, i));
      node.buffer = ab; node.connect(oc.destination); node.start();
      const r = await oc.startRendering();
      seg = { sampleRate: 48000, length: r.length, channels: seg.channels.map((_, i) => r.getChannelData(i)) };
    }
    const nch = Math.min(2, seg.channels.length), sr = seg.sampleRate, n = seg.length, frames = [];
    let config = null, error = null;
    const enc = new AudioEncoder({
      output(chunk, meta) {
        const b = new Uint8Array(chunk.byteLength);
        chunk.copyTo(b);
        frames.push(b);
        const d = meta && meta.decoderConfig && meta.decoderConfig.description;
        if (d) config = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(d).slice();
      },
      error(e) { error = e; },
    });
    enc.configure({ codec: AAC, sampleRate: sr, numberOfChannels: nch, bitrate: kbps * 1000 });
    // AAC blends each block with the one before, so the very first block comes out damaged.
    // Start with a block of silence and have the file tell players to skip it.
    const PRIME = 1024, B = 1024 * 16, all = n + PRIME;
    for (let o = 0; o < all && !error; o += B) {
      if (isCancelled && isCancelled()) { enc.close(); throw new Error("cancelled"); }
      const len = Math.min(B, all - o), d = new Float32Array(len * nch);
      const pad = o ? 0 : PRIME, from = o + pad - PRIME;
      for (let c = 0; c < nch; c++) d.set(seg.channels[c].subarray(from, from + len - pad), c * len + pad);
      for (let i = 0; i < d.length; i++) d[i] = d[i] < -1 ? -1 : d[i] > 1 ? 1 : d[i];
      const data = new AudioData({ format: "f32-planar", sampleRate: sr, numberOfFrames: len, numberOfChannels: nch, timestamp: Math.round(o * 1e6 / sr), data: d });
      enc.encode(data);
      data.close();
      while (enc.encodeQueueSize > 8 && !error) await new Promise((r) => setTimeout(r, 4));
      if (onProgress) onProgress(Math.min(1, o / all));
    }
    if (!error) await enc.flush().catch((e) => { error = error || e; });
    if (enc.state !== "closed") enc.close();
    if (error) throw new Error("the M4A encoder stopped: " + (error.message || error));
    if (!frames.length || !config) throw new Error("the M4A encoder gave no audio");
    if (onProgress) onProgress(1);
    return new Blob(mp4(frames, { samples: n, sampleRate: sr, channels: nch, bitrate: kbps * 1000, config, prime: PRIME, tags }), { type: "audio/mp4" });
  }

  return { flac, m4a, m4aSupported, md5 };
});
