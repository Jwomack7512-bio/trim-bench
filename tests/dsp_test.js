// Checks the sound engine (app/dsp.js).   Run: node tests/dsp_test.js
"use strict";
const D = require("../app/dsp.js");
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? ": " + info : ""}`); };
const SR = 48000;
const db = (x) => 20 * Math.log10(x);
const tone = (f, amp, secs, sr = SR) => Float32Array.from({ length: Math.round(secs * sr) }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / sr));
function music(secs, amp, seed = 1) { // noisy, beat-like stereo signal with peaks well above its average
  let r = seed;
  const rnd = () => { r = (r * 1103515245 + 12345) % 2147483648; return r / 1073741824 - 1; };
  const n = Math.round(secs * SR), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const beat = Math.exp(-((i % 24000) / 3000));
    const s = 0.35 * Math.sin(2 * Math.PI * 110 * i / SR) + 0.2 * Math.sin(2 * Math.PI * 660 * i / SR) + rnd() * 0.45 * beat;
    L[i] = amp * s; R[i] = amp * (s * 0.8 + rnd() * 0.05);
  }
  return [L, R];
}
const cat = (list) => { const o = new Float32Array(list.reduce((a, x) => a + x.length, 0)); let p = 0; for (const x of list) { o.set(x, p); p += x.length; } return o; };
// run pieces through an engine in odd-sized chunks
function render(cfg, pieces, chunk = 7919) {
  const e = new D.Engine({ sr: SR, nch: 2, ...cfg }), out = [[], []];
  const take = (r) => r.forEach((x, c) => out[c].push(x));
  for (const { ch, ...p } of pieces) {
    const off = p.off || 0;
    e.begin({ n: ch[0].length, ...p });
    for (let i = off; i < ch[0].length; i += chunk) take(e.push(ch.map((x) => x.slice(i, i + chunk))));
  }
  take(e.finish());
  return out.map(cat);
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const lufs = (ch, sr = SR) => { const m = new D.Meter(sr, ch.length); for (let i = 0; i < ch[0].length; i += 10007) m.push(ch.map((x) => x.subarray(i, i + 10007))); return m.result().lufs; };
const peak = (ch) => ch.reduce((m, x) => x.reduce((a, v) => Math.max(a, Math.abs(v)), m), 0);

const song = music(20, 0.8), n = song[0].length;

// ---- nothing set: nothing changes
check("no settings leaves the audio untouched", same(render({ total: n }, [{ ch: song }])[0], song[0]) && same(render({ total: n }, [{ ch: song }])[1], song[1]));
{
  const quiet = song.map((x) => x.map((v) => v * 0.5));
  const o = render({ total: n, limit: true }, [{ ch: quiet }]);
  check("limiter leaves quiet audio untouched, in time", same(o[0], quiet[0]));
}

// ---- 2.2's fade and join code, for an exact comparison
function old(segs, fade) {
  const total = segs.reduce((a, s) => a + s[0].length, 0), seams = [];
  let o = 0;
  const channels = [0, 1].map((c) => cat(segs.map((s) => s[c])));
  segs.forEach((s, i) => { o += s[0].length; if (i < segs.length - 1) seams.push(o); });
  const T = Math.max(2, Math.min(Math.round(0.005 * SR), Math.floor(total / 8)));
  for (const ch of channels) for (const m of seams) for (let k = 0; k < T; k++) { const g = k / T; if (m - 1 - k >= 0) ch[m - 1 - k] *= g; if (m + k < total) ch[m + k] *= g; }
  if (fade > 0) {
    const F = Math.max(2, Math.min(Math.round(fade * SR), Math.floor(total / 3))), curve = new Float32Array(F);
    for (let k = 0; k < F; k++) curve[k] = 0.5 - 0.5 * Math.cos((Math.PI * k) / F);
    for (const ch of channels) for (let k = 0; k < F; k++) { ch[k] *= curve[k]; ch[total - 1 - k] *= curve[k]; }
  }
  return channels;
}
for (const fade of [0.005, 1.5]) {
  const segs = [[1000, 200000], [250000, 250400], [400000, 700000]].map(([a, b]) => song.map((x) => x.slice(a, b)));
  const all = [0, 1].map((c) => cat(segs.map((s) => s[c]))), total = all[0].length, F = Math.min(Math.round(fade * SR), Math.floor(total / 3));
  const marks = [segs[0][0].length, segs[0][0].length + segs[1][0].length].map((at) => ({ at, l: true, r: true }));
  const a = old(segs, fade), b = render({ total, fi: F, fo: F }, [{ ch: all, marks }], 331);
  check(`joins with a ${fade} s fade match version 2.2 exactly`, same(a[0], b[0]) && same(a[1], b[1]));
}

// ---- loudness
{
  const s = tone(997, 1, 10), z = new Float32Array(s.length);
  check("reference tone, one channel at 0 dB, is -3.01 LUFS", Math.abs(lufs([s, z]) + 3.01) < 0.05, lufs([s, z]).toFixed(3));
  const q = tone(997, D.dbToGain(-23), 10);
  check("reference tone, both channels at -23 dB, is -23 LUFS", Math.abs(lufs([q, q]) + 23) < 0.05, lufs([q, q]).toFixed(3));
  const q44 = tone(997, D.dbToGain(-23), 10, 44100), q32 = tone(997, D.dbToGain(-23), 10, 32000);
  check("same at 44.1 and 32 kHz", Math.abs(lufs([q44, q44], 44100) + 23) < 0.05 && Math.abs(lufs([q32, q32], 32000) + 23) < 0.05);
  // EBU 3341 style gating: silence and very quiet parts must not pull the number down
  const gated = cat([q, new Float32Array(SR * 10), tone(997, D.dbToGain(-50), 10), q]);
  check("silent and very quiet stretches are ignored", Math.abs(lufs([gated, gated]) + 23) < 0.1, lufs([gated, gated]).toFixed(3));
  check("silence measures as silence", lufs([z, z]) === -Infinity && D.matchDb(-Infinity) === 0);
}
for (const amp of [0.05, 0.2, 0.5, 1]) {
  const ch = music(20, amp, 7), before = lufs(ch), gain = D.dbToGain(D.matchDb(before));
  const o = render({ total: n, limit: true }, [{ ch, gain }]);
  check(`a song at ${before.toFixed(1)} LUFS is matched to -14`, Math.abs(lufs(o) + 14) < 0.5, `${lufs(o).toFixed(2)}, peak ${db(peak(o)).toFixed(2)} dB`);
}

// ---- limiter
for (const boost of [6, 12, 24]) {
  const o = render({ total: n, limit: true }, [{ ch: song, gain: D.dbToGain(boost) }]);
  check(`limiter holds peaks under -1 dB at +${boost} dB`, db(peak(o)) <= -0.9999 && o[0].length === n, `${db(peak(o)).toFixed(3)} dB`);
}
{
  const click = [new Float32Array(SR), new Float32Array(SR)];
  click[0][20000] = 4; click[1][20000] = -4;
  const o = render({ total: SR, limit: true }, [{ ch: click }], 777);
  check("a sudden peak is caught and stays in place", Math.abs(o[0][20000] - D.dbToGain(-1)) < 1e-4 && peak(o) <= D.dbToGain(-1) + 1e-6);
}
check("chunk size makes no difference", same(render({ total: n, limit: true, fi: 9000, fo: 30000 }, [{ ch: song, gain: 3 }], 501)[0], render({ total: n, limit: true, fi: 9000, fo: 30000 }, [{ ch: song, gain: 3 }], 48000)[0]));

// ---- fades
{
  const ones = [0, 1].map(() => new Float32Array(SR * 10).fill(0.5)), N = SR * 10;
  const [o] = render({ total: N }, [{ ch: ones, fi: SR * 2, fo: SR * 4 }]);
  check("fade in and out have their own lengths", o[0] === 0 && Math.abs(o[SR] - 0.25) < 1e-3 && o[SR * 2] === 0.5 && o[SR * 6 - 1] === 0.5 && Math.abs(o[SR * 8] - 0.25) < 1e-3 && Math.abs(o[N - 1]) < 1e-6);
}

// ---- crossfade
{
  const A = [0, 1].map(() => tone(300, 0.4, 10)), B = [0, 1].map(() => tone(1000, 0.4, 8)), X = SR * 3;
  const lay = D.layout([A[0].length, B[0].length], X);
  check("a 3 s crossfade makes the result 3 s shorter", lay.total === SR * 15 && lay.at[1] === SR * 7);
  const pcs = [{ ch: A, xout: lay.x[1] }, { ch: B, xin: lay.x[1] }];
  const o = render({ total: lay.total, limit: true }, pcs);
  const rms = (x, a, b) => Math.sqrt(x.subarray(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
  const mid = Math.round(SR * 8.5);
  check("length is right and the level holds steady through it", o[0].length === lay.total && Math.abs(db(rms(o[0], mid - 4800, mid + 4800) / rms(A[0], 0, SR))) < 0.5);
  check("the first part plays alone before it, the second alone after it", same(o[0].subarray(0, SR * 7 - 300), A[0].subarray(0, SR * 7 - 300)) && same(o[0].subarray(SR * 10 + 300), B[0].subarray(SR * 3 + 300)));
  // starting the preview in the middle of the crossfade gives the same audio from there on
  const from = SR * 8, C = [0, 1].map(() => tone(500, 0.2, 5));
  const lay3 = D.layout([A[0].length, B[0].length, C[0].length], X);
  const all = [{ ch: A, xout: lay3.x[1] }, { ch: B, xin: lay3.x[1], xout: lay3.x[2] }, { ch: C, xin: lay3.x[2] }];
  const full = render({ total: lay3.total, fo: 5000 }, all);
  const part = render({ total: lay3.total, fo: 5000, from }, [{ ...all[0], off: from }, { ...all[1], off: from - lay3.at[1] }, all[2]]);
  // piece 1 only gives its tail here; the output starts inside piece 2
  check("starting inside a crossfade matches the full render", same(part[0], full[0].subarray(from)), `${part[0].length} samples`);
  check("a crossfade never eats more than half a part", D.layout([1000, 400, 1000], 900).x.join() === "0,200,200");
  check("very long parts are laid out correctly", D.layout([9e9, 9e9], 3e6).total === 18e9 - 3e6);
}

console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
