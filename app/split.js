/* Trim Bench — audio analysis.
   Waveform peaks, loudness envelope, song-boundary detection and tracklist parsing.
   Runs in the page (window.TBSplit) and in Node for tests (module.exports). */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TBSplit = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  /* ------------------------------------------------------------ helpers */
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const pause = (typeof window !== "undefined" && typeof MessageChannel !== "undefined")
    ? (() => {
        const mc = new MessageChannel(), q = [];
        mc.port1.onmessage = () => { const r = q.shift(); if (r) r(); };
        return () => new Promise((r) => { q.push(r); mc.port2.postMessage(0); });
      })()
    : () => new Promise((r) => (typeof setImmediate === "function" ? setImmediate(r) : setTimeout(r, 0)));

  function pct(values, q) {
    if (!values.length) return 0;
    const a = Float64Array.from(values).sort();
    return a[clamp(Math.round(q * (a.length - 1)), 0, a.length - 1)];
  }

  // Run fn(from, to) over [0, n) in slices, handing control back to the page every ~25 ms.
  async function sliced(n, step, fn, onProgress, isCancelled) {
    let t = now();
    for (let i = 0; i < n; i += step) {
      fn(i, Math.min(n, i + step));
      if (now() - t > 25) {
        if (isCancelled && isCancelled()) throw new Error("cancelled");
        if (onProgress) onProgress(Math.min(1, (i + step) / n));
        await pause();
        t = now();
      }
    }
    if (onProgress) onProgress(1);
  }

  /* ------------- one streaming pass: peaks, loudness envelope, sound fingerprints */
  // src is an AudioBuffer-like object (getChannelData) or a long-recording source
  // with pieces(seconds) that yields consecutive decoded chunks. Nothing here needs
  // the whole recording in memory at once.
  const BS0 = 256, LEVEL_F = 16;

  async function* bufferPieces(buf) {
    const ch = [];
    for (let c = 0; c < buf.numberOfChannels; c++) ch.push(buf.getChannelData(c));
    yield { channels: ch };
  }

  async function prepare(src, onProgress, isCancelled) {
    const sr = src.sampleRate, nch = src.numberOfChannels;
    const nEst = src.length;
    const nb = Math.ceil(nEst / BS0) + 64;
    let mn = new Float32Array(nb), mx = new Float32Array(nb);
    const hop = Math.max(1, Math.round(sr * 0.02));
    let env = new Float32Array(Math.ceil(nEst / hop) + 64);
    let b = 0, kb = 0, lo = Infinity, hi = -Infinity, e = 0, ke = 0, acc = 0;

    // sound fingerprints, from a mono stream decimated to ~11 kHz
    const dec = Math.max(1, Math.round(sr / 11025)), srd = sr / dec;
    const N = 2048, H = 0.25, NB = 24, D = NB + 12;
    const nf = Math.max(1, Math.floor(nEst / sr / H));
    const fLo = 60, fHi = Math.min(5000, srd * 0.45);
    const bandOf = new Int16Array(N / 2).fill(-1), pcOf = new Int8Array(N / 2).fill(-1);
    for (let k = 1; k < N / 2; k++) {
      const f = k * srd / N;
      if (f >= fLo && f < fHi) bandOf[k] = Math.min(NB - 1, Math.floor(NB * Math.log(f / fLo) / Math.log(fHi / fLo)));
      if (f >= 80 && f <= 2000) pcOf[k] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12;
    }
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    const fft = makeFFT(N), re = new Float64Array(N), im = new Float64Array(N);
    const feat = new Float32Array(nf * D), rms = new Float32Array(nf);
    const band = new Float64Array(NB), chroma = new Float64Array(12);
    let ring = new Float32Array(1 << 17), rStart = 0, rLen = 0, dAcc = 0, dK = 0, f = 0;
    const frameStart = (k) => Math.round((k + 0.5) * H * srd) - (N >> 1);

    function doFrame(k) {
      const s0 = frameStart(k);
      let pw = 0;
      for (let m = 0; m < N; m++) {
        const j = s0 + m - rStart;
        const v = j >= 0 && j < rLen ? ring[j] : 0;
        pw += v * v;
        re[m] = v * win[m]; im[m] = 0;
      }
      rms[k] = 10 * Math.log10(pw / N + 1e-10);
      fft(re, im);
      band.fill(0); chroma.fill(0);
      for (let q = 1; q < N / 2; q++) {
        const p = re[q] * re[q] + im[q] * im[q];
        const bi = bandOf[q];
        if (bi >= 0) band[bi] += p;
        const pc = pcOf[q];
        if (pc >= 0) chroma[pc] += Math.sqrt(p);
      }
      const o = k * D;
      let mean = 0;
      for (let q = 0; q < NB; q++) { const v = Math.log10(band[q] + 1e-12); feat[o + q] = v; mean += v; }
      mean /= NB;
      for (let q = 0; q < NB; q++) feat[o + q] -= mean; // spectral shape only: fades don't count
      let cs = 0;
      for (let q = 0; q < 12; q++) cs += chroma[q];
      for (let q = 0; q < 12; q++) feat[o + NB + q] = cs > 0 ? chroma[q] / cs : 0;
    }
    function frames() {
      while (f < nf && frameStart(f) + N <= rStart + rLen) doFrame(f++);
    }
    function pushD(v) {
      if (rLen === ring.length) {
        const keep = Math.max(rStart, f < nf ? frameStart(f) : rStart + rLen);
        const drop = Math.min(rLen, keep - rStart);
        if (drop > 0) { ring.copyWithin(0, drop, rLen); rLen -= drop; rStart += drop; }
        if (rLen === ring.length) { const g = new Float32Array(ring.length * 2); g.set(ring); ring = g; }
      }
      ring[rLen++] = v;
    }

    const inv = 1 / nch;
    let total = 0;
    const it = src.pieces ? src.pieces(60) : bufferPieces(src);
    for await (const piece of it) {
      const ch = piece.channels, len = ch[0].length, L = ch[0], R = nch > 1 ? ch[1] : null;
      const base = total;
      await sliced(len, 1 << 16, (i0, i1) => {
        for (let i = i0; i < i1; i++) {
          let v;
          if (nch === 2) v = (L[i] + R[i]) * 0.5;
          else if (nch === 1) v = L[i];
          else { v = 0; for (let c = 0; c < nch; c++) v += ch[c][i]; v *= inv; }
          if (v !== v) v = 0; // NaN guard: one bad sample would poison every running sum
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          if (++kb === BS0) {
            if (b >= mn.length) { const g1 = new Float32Array(mn.length * 2), g2 = new Float32Array(mn.length * 2); g1.set(mn); g2.set(mx); mn = g1; mx = g2; }
            mn[b] = lo; mx[b] = hi; b++; kb = 0; lo = Infinity; hi = -Infinity;
          }
          acc += v * v;
          if (++ke === hop) {
            if (e >= env.length) { const g = new Float32Array(env.length * 2); g.set(env); env = g; }
            env[e++] = acc / hop; acc = 0; ke = 0;
          }
          dAcc += v;
          if (++dK === dec) { pushD(dAcc / dec); dAcc = 0; dK = 0; }
        }
        frames();
      }, onProgress && nEst ? (p) => onProgress(Math.min(1, (base + p * len) / nEst)) : null, isCancelled);
      total += len;
    }
    while (f < nf) doFrame(f++); // the last frames run past the end: zero padded
    if (kb) { if (b >= mn.length) { const g1 = new Float32Array(b + 1), g2 = new Float32Array(b + 1); g1.set(mn); g2.set(mx); mn = g1; mx = g2; } mn[b] = lo; mx[b] = hi; b++; }
    if (ke) { if (e >= env.length) { const g = new Float32Array(e + 1); g.set(env); env = g; } env[e++] = acc / ke; }
    mn = mn.slice(0, Math.max(1, b)); mx = mx.slice(0, Math.max(1, b)); env = env.slice(0, Math.max(1, e));

    let peak = 0;
    for (let i = 0; i < mn.length; i++) { const a = Math.max(-mn[i], mx[i]); if (a > peak) peak = a; }
    const levels = [{ bs: BS0, min: mn, max: mx }];
    while (levels[levels.length - 1].min.length > 1024) {
      const p = levels[levels.length - 1], m = Math.ceil(p.min.length / LEVEL_F);
      const a = new Float32Array(m), z = new Float32Array(m);
      for (let j = 0; j < m; j++) {
        let l = Infinity, h = -Infinity;
        for (let k = j * LEVEL_F, kend = Math.min(p.min.length, k + LEVEL_F); k < kend; k++) {
          if (p.min[k] < l) l = p.min[k];
          if (p.max[k] > h) h = p.max[k];
        }
        a[j] = l; z[j] = h;
      }
      levels.push({ bs: p.bs * LEVEL_F, min: a, max: z });
    }
    const prep = { sr, n: total, duration: total / sr, levels, env, envHop: hop / sr, peak };
    prep._feat = { nf, D, NB, hop: H, feat, rms };
    return prep;
  }

  /* ---------------------------------------------- loudness bookkeeping */
  function loudness(prep) {
    if (prep._loud) return prep._loud;
    const env = prep.env, n = env.length, hopT = prep.envHop;
    const ps = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + env[i];
    const half = Math.max(1, Math.round(0.05 / hopT));
    const sm = new Float32Array(n); // 100 ms smoothed level, dBFS
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - half), b = Math.min(n, i + half + 1);
      sm[i] = 10 * Math.log10((ps[b] - ps[a]) / (b - a) + 1e-10);
    }
    const sample = [];
    for (let i = 0; i < n; i += 5) if (sm[i] > -90) sample.push(sm[i]);
    const gl = sample.length ? pct(sample, 0.9) : -20;
    const silThr = clamp(gl - 35, -70, -40);

    const perSec = Math.max(1, Math.round(1 / hopT));
    const ns = Math.max(1, Math.ceil(n / perSec));
    const secDb = new Float32Array(ns);
    for (let s = 0; s < ns; s++) {
      const a = s * perSec, b = Math.min(n, a + perSec);
      secDb[s] = b > a ? 10 * Math.log10((ps[b] - ps[a]) / (b - a) + 1e-10) : -100;
    }
    const runs = [];
    let start = -1;
    for (let i = 0; i <= n; i++) {
      const quiet = i < n && sm[i] < silThr;
      if (quiet && start < 0) start = i;
      else if (!quiet && start >= 0) {
        const dur = (i - start) * hopT;
        if (dur >= 0.2) runs.push({ start: start * hopT, end: Math.min(prep.duration, i * hopT), dur });
        start = -1;
      }
    }
    let c0 = 0, c1 = n - 1;
    while (c0 < n && sm[c0] < silThr) c0++;
    while (c1 > c0 && sm[c1] < silThr) c1--;
    let contentStart = 0, contentEnd = prep.duration;
    if (c0 < n) {
      contentStart = Math.max(0, c0 * hopT - 0.05);
      contentEnd = Math.min(prep.duration, (c1 + 1) * hopT + 0.25);
    }
    prep._loud = { sm, gl, silThr, secDb, runs, contentStart, contentEnd, hopT };
    return prep._loud;
  }

  /* -------------------------------------- pass 2: spectral fingerprints */
  function makeFFT(N) {
    const bits = Math.round(Math.log2(N));
    const rev = new Uint32Array(N);
    for (let i = 0; i < N; i++) {
      let r = 0, x = i;
      for (let j = 0; j < bits; j++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[i] = r;
    }
    const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = Math.sin(2 * Math.PI * i / N); }
    return function fft(re, im) {
      for (let i = 0; i < N; i++) {
        const j = rev[i];
        if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
      }
      for (let size = 2; size <= N; size <<= 1) {
        const h = size >> 1, step = N / size;
        for (let i = 0; i < N; i += size) {
          for (let j = i, k = 0; j < i + h; j++, k += step) {
            const l = j + h;
            const tre = re[l] * cos[k] + im[l] * sin[k];
            const tim = im[l] * cos[k] - re[l] * sin[k];
            re[l] = re[j] - tre; im[l] = im[j] - tim;
            re[j] += tre; im[j] += tim;
          }
        }
      }
    };
  }

  // Features are computed during prepare(); kept for older callers.
  async function analyze(buf, prep) {
    return prep._feat;
  }

  /* -------------------------------------------------- boundary scoring */
  // How different the 12 s before each moment sounds from the 12 s after it.
  function novelty(F, L) {
    const { nf, D, NB, feat, rms, hop } = F;
    const w = new Float32Array(nf);
    for (let f = 0; f < nf; f++) w[f] = rms[f] > L.silThr + 6 ? 1 : 0;
    const mu = new Float64Array(D), sd = new Float64Array(D);
    let W = 0;
    for (let f = 0; f < nf; f++) if (w[f]) { W++; for (let d = 0; d < D; d++) mu[d] += feat[f * D + d]; }
    if (W < 8) return { nov: new Float32Array(nf), scale: 1 };
    for (let d = 0; d < D; d++) mu[d] /= W;
    for (let f = 0; f < nf; f++) if (w[f]) for (let d = 0; d < D; d++) { const x = feat[f * D + d] - mu[d]; sd[d] += x * x; }
    const scale = new Float64Array(D);
    for (let d = 0; d < D; d++) scale[d] = (d < NB ? 1 : 0.9) / (Math.sqrt(sd[d] / W) + 1e-6);

    const P = new Float64Array((nf + 1) * D), PW = new Float64Array(nf + 1);
    for (let f = 0; f < nf; f++) {
      PW[f + 1] = PW[f] + w[f];
      const a = f * D, b = (f + 1) * D;
      for (let d = 0; d < D; d++) P[b + d] = P[a + d] + (w[f] ? (feat[a + d] - mu[d]) * scale[d] : 0);
    }
    const K = Math.round(12 / hop), G = Math.round(1 / hop), need = K * 0.3;
    const dist = (a0, a1, b0, b1) => {
      a0 = Math.max(0, a0); a1 = Math.max(0, a1); b0 = Math.min(nf, b0); b1 = Math.min(nf, b1);
      const wa = PW[a1] - PW[a0], wb = PW[b1] - PW[b0];
      if (a1 <= a0 || b1 <= b0 || wa < need || wb < need) return -1;
      let s = 0;
      for (let d = 0; d < D; d++) {
        const ma = (P[a1 * D + d] - P[a0 * D + d]) / wa, mb = (P[b1 * D + d] - P[b0 * D + d]) / wb;
        s += (ma - mb) * (ma - mb);
      }
      return Math.sqrt(s / D);
    };
    // Clear silent gaps are almost certainly song breaks; never compare across them.
    const bars = [];
    for (const r of L.runs) {
      if (r.dur >= 0.4 && r.start > L.contentStart + 0.01 && r.end < L.contentEnd - 0.01) bars.push(Math.round((r.start + r.end) / 2 / hop));
    }
    // A song change makes the music differ on both sides as far as we look (up to the
    // neighbouring gaps). A breakdown or solo inside a song differs only for a while:
    // somewhere a little further on (or back) the music matches again, so the smallest
    // distance found stays low.
    const nov = new Float32Array(nf);
    let bi = 0;
    for (let f = 0; f < nf; f++) {
      const near = dist(f - K, f - G, f + G, f + K);
      if (near < 0) continue;
      while (bi < bars.length && bars[bi] <= f + G) bi++;
      const nextBar = bi < bars.length ? bars[bi] : nf;
      let pb = bi - 1;
      while (pb >= 0 && bars[pb] >= f - G) pb--;
      const prevBar = pb >= 0 ? bars[pb] : 0;
      let m = near;
      // Near the edge of a breakdown, both adjacent windows can include some
      // of it. Also try the next full window away, staying inside known gaps.
      const outer = f - 2 * K >= prevBar && f + 2 * K <= nextBar;
      let outerMin = Infinity;
      for (let o = K; o <= 7 * K; o += K) {
        if (f + o + K <= nextBar) {
          const d = dist(f - K, f - G, f + o, f + o + K);
          if (d >= 0 && d < m) m = d;
          if (outer) {
            const far = dist(f - 2 * K, f - K, f + o, f + o + K);
            if (far >= 0 && far < outerMin) outerMin = far;
          }
        }
        if (f - o - K >= prevBar) {
          const d = dist(f - o - K, f - o, f + G, f + K);
          if (d >= 0 && d < m) m = d;
          if (outer && o > K) {
            const far = dist(f - o - K, f - o, f + K, f + 2 * K);
            if (far >= 0 && far < outerMin) outerMin = far;
          }
        }
      }
      // Only a much closer match should move a peak away from a real crossfade.
      nov[f] = outerMin < m * 0.5 ? outerMin : m;
    }
    // Typical within-song novelty, measured away from the clear gaps, sets the scale.
    const away = [];
    let b2 = 0;
    for (let f = 0; f < nf; f++) {
      if (!(nov[f] > 0)) continue;
      while (b2 < bars.length && bars[b2] < f - K) b2++;
      if (b2 < bars.length && bars[b2] <= f + K) continue;
      away.push(nov[f]);
    }
    const pool = away.length >= nf * 0.2 ? away : Array.from(nov).filter((v) => v > 0);
    return { nov, scale: pool.length ? pct(pool, 0.5) : 1 };
  }

  function scoreCurve(prep, F, L) {
    const { nf, hop } = F;
    const { nov, scale } = novelty(F, L);
    const score = new Float32Array(nf), parts = { dip: new Float32Array(nf), nov: new Float32Array(nf), sil: new Float32Array(nf), raw: new Float32Array(nf) };
    const { sm, hopT, secDb, runs } = L;
    const r = Math.round(0.4 / hopT), ns = secDb.length;
    let ri = 0;
    for (let f = 0; f < nf; f++) {
      const t = (f + 0.5) * hop;
      const ci = Math.round(t / hopT);
      let mn = Infinity;
      for (let i = Math.max(0, ci - r); i <= Math.min(sm.length - 1, ci + r); i++) if (sm[i] < mn) mn = sm[i];
      // A valley: loud a few seconds before AND a few seconds after. A breakdown inside
      // a song gets quieter and stays quiet, so it is not a valley.
      const s = Math.floor(t);
      let before = -100, after = -100;
      for (let k = Math.max(0, s - 6); k < Math.min(ns, s); k++) if (secDb[k] > before) before = secDb[k];
      for (let k = Math.max(0, s + 1); k <= Math.min(ns - 1, s + 6); k++) if (secDb[k] > after) after = secDb[k];
      const dip = clamp((Math.min(before, after) - mn - 6) / 24, 0, 1);
      const raw = scale > 0 ? nov[f] / scale : 0;
      const nz = clamp(raw / 24, 0, 1);
      while (ri < runs.length && runs[ri].end < t - 0.4) ri++;
      let sil = 0;
      for (let k = ri; k < runs.length && runs[k].start <= t + 0.4; k++) {
        if (runs[k].start <= L.contentStart + 0.01 || runs[k].end >= L.contentEnd - 0.01) continue;
        sil = Math.max(sil, 0.35 + 0.25 * Math.min(1, runs[k].dur / 1.5));
      }
      parts.dip[f] = dip; parts.nov[f] = nz; parts.sil[f] = sil; parts.raw[f] = raw;
      // a partial dip only counts when the sound changes too; a deep one counts alone
      score[f] = 0.5 * dip * Math.max(dip, nz) + 0.5 * nz + sil;
    }
    return { score, parts, hop };
  }

  function candidates(curve, L, radius) {
    const { score, hop } = curve, n = score.length, R = Math.round(radius / hop), out = [];
    for (let f = 0; f < n; f++) {
      const v = score[f];
      if (v < 0.12) continue;
      const t = (f + 0.5) * hop;
      if (t <= L.contentStart + 1 || t >= L.contentEnd - 1) continue;
      let isMax = true;
      for (let k = Math.max(0, f - R); k <= Math.min(n - 1, f + R); k++) {
        if (score[k] > v || (score[k] === v && k < f)) { isMax = false; break; }
      }
      if (isMax) out.push({ t, score: v, dip: curve.parts.dip[f], nov: curve.parts.nov[f], sil: curve.parts.sil[f], raw: curve.parts.raw[f] });
    }
    return out;
  }

  function fits(t, chosen, L, minLen) {
    if (t - L.contentStart < minLen || L.contentEnd - t < minLen) return false;
    for (const c of chosen) if (Math.abs(c.t - t) < minLen) return false;
    return true;
  }

  function pickCount(cands, need, minLen, L, curve) {
    const sorted = cands.slice().sort((a, b) => b.score - a.score);
    const chosen = [];
    for (const f of [1, 0.6, 0.35]) {
      for (const c of sorted) {
        if (chosen.length >= need) break;
        if (!chosen.includes(c) && fits(c.t, chosen, L, minLen * f)) chosen.push(c);
      }
    }
    // Still short: split the longest stretches at their most likely moment.
    while (chosen.length < need) {
      const ts = [L.contentStart, ...chosen.map((c) => c.t).sort((a, b) => a - b), L.contentEnd];
      let gi = 0;
      for (let i = 1; i < ts.length - 1; i++) if (ts[i + 1] - ts[i] > ts[gi + 1] - ts[gi]) gi = i;
      const a = ts[gi], b = ts[gi + 1], m = (b - a) * 0.2;
      let best = null;
      for (let f = Math.ceil((a + m) / curve.hop); f < Math.floor((b - m) / curve.hop); f++) {
        if (!best || curve.score[f] > best.score) best = { t: (f + 0.5) * curve.hop, score: curve.score[f], dip: 0, nov: 0, sil: 0 };
      }
      if (!best || b - a < 2) break;
      chosen.push(best);
    }
    return chosen;
  }

  function pickThreshold(cands, thr, minLen, L) {
    const chosen = [];
    for (const c of cands.slice().sort((a, b) => b.score - a.score)) {
      if (c.score < thr) break;
      if (fits(c.t, chosen, L, minLen)) chosen.push(c);
    }
    return chosen;
  }

  /* ---------------------------------------------- placing the cut itself */
  // Given a rough boundary time, find where song A should end and song B begin.
  function cutAt(L, t, win) {
    let best = null;
    for (const r of L.runs) {
      if (r.end < t - win || r.start > t + win) continue;
      if (r.start <= L.contentStart + 0.01 || r.end >= L.contentEnd - 0.01) continue;
      const dist = Math.max(0, r.start - t, t - r.end);
      const sc = Math.min(r.dur, 3) - dist * 0.6;
      if (!best || sc > best.sc) best = { r, sc };
    }
    if (best) {
      const r = best.r;
      const endPrev = Math.min(r.end, r.start + Math.min(0.3, r.dur * 0.4));
      const startNext = Math.max(endPrev, r.end - Math.min(0.08, r.dur * 0.2));
      return { endPrev, startNext, kind: "gap" };
    }
    const { sm, hopT } = L, w = Math.min(win, 1.5);
    const i0 = Math.max(0, Math.floor((t - w) / hopT)), i1 = Math.min(sm.length - 1, Math.ceil((t + w) / hopT));
    let bi = clamp(Math.round(t / hopT), 0, sm.length - 1), bv = Infinity;
    for (let i = i0; i <= i1; i++) {
      const v = sm[i] + Math.abs(i * hopT - t) * 2; // prefer the quietest moment close to t
      if (v < bv) { bv = v; bi = i; }
    }
    const c = (bi + 0.5) * hopT;
    return { endPrev: c, startNext: c, kind: "quiet" };
  }

  function songsFromCuts(L, times, win) {
    const out = [];
    let start = L.contentStart;
    for (const t of times.slice().sort((a, b) => a - b)) {
      const c = cutAt(L, t, win);
      if (c.endPrev - start > 1) { out.push({ start, end: c.endPrev, cut: c.kind }); start = c.startNext; }
    }
    if (L.contentEnd - start > 1) out.push({ start, end: L.contentEnd });
    else if (out.length) out[out.length - 1].end = L.contentEnd;
    return out;
  }

  /* ---------------------------------------------------------- public: detect */
  function detect(prep, F, opts) {
    opts = opts || {};
    const L = loudness(prep);
    const curve = scoreCurve(prep, F, L);
    const minLen = Math.max(5, opts.minLen || 30);
    const cands = candidates(curve, L, Math.min(8, minLen / 3));
    let chosen;
    if (opts.count && opts.count >= 2) chosen = pickCount(cands, Math.round(opts.count) - 1, minLen, L, curve);
    else if (opts.count === 1) chosen = [];
    else chosen = pickThreshold(cands, 0.55 - 0.5 * clamp(opts.sensitivity == null ? 0.5 : opts.sensitivity, 0, 1), minLen, L);
    const songs = songsFromCuts(L, chosen.map((c) => c.t), 2.5);
    return { songs, candidates: cands, chosen, curve, content: { start: L.contentStart, end: L.contentEnd } };
  }

  // Songs from known start times (YouTube chapters, a pasted tracklist).
  function fromMarks(prep, marks, opts) {
    opts = opts || {};
    const L = loudness(prep), dur = prep.duration, snap = opts.snap !== false;
    const m = marks.filter((x) => x.start >= 0 && x.start < dur - 0.5).sort((a, b) => a.start - b.start);
    const out = [];
    for (let i = 0; i < m.length; i++) {
      let start = m[i].start;
      if (i === 0 && snap) start = start <= L.contentStart + 3 ? Math.max(start, L.contentStart) : cutAt(L, start, 4).startNext;
      out.push({ start, end: dur, title: m[i].title || "" });
    }
    for (let i = 0; i < out.length; i++) {
      if (i + 1 < out.length) {
        if (snap) {
          const c = cutAt(L, m[i + 1].start, 4);
          out[i].end = c.endPrev; out[i + 1].start = c.startNext;
        } else out[i].end = out[i + 1].start;
      } else out[i].end = snap ? Math.max(out[i].start + 0.5, L.contentEnd) : dur;
      if (m[i].end && !snap && i === out.length - 1) out[i].end = Math.min(dur, m[i].end);
    }
    return out.filter((s) => s.end - s.start >= 0.5);
  }

  /* ---------------------------------------------------- tracklist parsing */
  const TS = /(^|[^\d:])((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\.\d+)?(?![\d:])/g;

  function tsToSec(s) {
    const p = s.split(":").map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  }

  function cleanTitle(s) {
    let t = String(s || "").replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, " ");
    for (let i = 0; i < 3; i++) {
      t = t.replace(/^[\s\-–—|:.,;)\]}>#*•·~]+/, "")
        .replace(/^(?:track\s*)?\d{1,3}\s*[.)\-–—:]\s+/i, "")
        .replace(/^0\d{1,2}\s+(?=\D)/, "");
    }
    return t.replace(/[\s\-–—|:.,;(\[{<~]+$/, "").replace(/\s{2,}/g, " ").trim();
  }

  function parseTracklist(text, duration) {
    const items = [], titles = [];
    for (const raw of String(text || "").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      TS.lastIndex = 0;
      const m = TS.exec(line);
      if (m) {
        const time = tsToSec(m[2]);
        TS.lastIndex = 0;
        const title = cleanTitle(line.replace(TS, (all, pre) => pre + " "));
        items.push({ time, title });
      } else {
        const t = cleanTitle(line);
        if (t) titles.push(t);
      }
    }
    if (!items.length) return { kind: "titles", titles, items: [] };
    const times = items.map((i) => i.time);
    const mono = times.every((v, i) => i === 0 || v > times[i - 1]);
    const sum = times.reduce((a, b) => a + b, 0);
    let kind;
    if (mono && times[0] <= 5) kind = "starts";
    else if (duration && Math.abs(sum - duration) / duration < 0.12) kind = "lengths";
    else kind = mono ? "starts" : "lengths";
    return { kind, items, titles };
  }

  function marksFromItems(items, kind) {
    if (kind === "lengths") {
      let t = 0;
      return items.map((it) => { const m = { start: t, title: it.title }; t += it.time; return m; });
    }
    return items.map((it) => ({ start: it.time, title: it.title }));
  }

  return { prepare, analyze, loudness, detect, fromMarks, cutAt, parseTracklist, marksFromItems, cleanTitle, _pct: pct };
});
