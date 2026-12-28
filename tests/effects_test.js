// Checks the effects in app/dsp.js: speed, pitch, drums, bass line, tone, noise cleanup, hum.
// Run: node tests/effects_test.js   or in parts side by side: node tests/effects_test.js 1/4 (then 2/4, 3/4 and 4/4)
"use strict";
const D = require("../app/dsp.js");
const [PART, PARTS] = (process.argv[2] || "1/1").split("/").map(Number);
let failed = 0, turn = 0;
const part = (run) => { if (turn++ % PARTS === PART - 1) run(); };
const check = (name, ok, info) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? ": " + info : ""}`); };
const SR = 48000, db = (x) => 20 * Math.log10(x + 1e-12);
const make = (secs, f) => { const n = Math.round(secs * SR); return [0, 1].map((c) => Float32Array.from({ length: n }, (_, i) => f(i / SR, i, c))); };
const sin = (f, t) => Math.sin(2 * Math.PI * f * t);
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };
const cat = (list) => { const o = new Float32Array(list.reduce((a, x) => a + x.length, 0)); let p = 0; for (const x of list) { o.set(x, p); p += x.length; } return o; };
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
function amp(x, f, a = SR, b = x.length - SR) { // level of one frequency
  let s = 0, c = 0, w = 0;
  for (let i = a; i < b; i++) { const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i - a) / (b - a)); s += x[i] * h * sin(f, i / SR); c += x[i] * h * Math.cos(2 * Math.PI * f * i / SR); w += h; }
  return 2 * Math.hypot(s, c) / w;
}
// one part through the engine with effects
function run(ch, chain, { chunk = 48000, off = 0, pre = [], limit = false, gain = 1 } = {}) {
  const N = ch[0].length, n = D.outSamples(N, chain), from = D.chainFrom(chain, SR, off), out = ch.map(() => []);
  const e = new D.Engine({ sr: SR, nch: ch.length, total: n, from: off, limit }), take = (r) => r.forEach((x, c) => out[c].push(x));
  e.begin({ n, off, chain, inN: N, inFrom: from, pre, gain });
  for (let o = from; o < N; o += chunk) take(e.push(ch.map((x) => x.slice(o, o + chunk))));
  take(e.finish());
  return out.map(cat);
}
const diff = (a, b, o = 0) => { let w = 0; for (let i = 0; i < b.length; i++) w = Math.max(w, Math.abs(a[i + o] - b[i])); return w; };
const measure = (ch, fx) => { const m = new D.Meter(SR, ch.length, fx); for (let o = 0; o < ch[0].length; o += 30011) m.push(ch.map((x) => x.slice(o, o + 30011))); return m.result().lufs; };

// ---- speed and pitch
const F = [110, 220, 277.2, 329.6, 440, 880, 2637], level = (c, k) => 0.09 * (c ? 1 - k * 0.1 : 0.4 + k * 0.1);
const chord = make(8, (t, i, c) => F.reduce((a, f, k) => a + level(c, k) * Math.sin(2 * Math.PI * f * t + k), 0));
for (const [speed, pitch] of [[1.1, 0], [0.8, 0], [1.5, 0], [0.5, 0], [2, 0], [1, 3], [1, -5], [1, 12], [1.25, 2], [0.5, -12]]) part(() => {
  const y = run(chord, { speed, pitch }), r = Math.pow(2, pitch / 12);
  const off = Math.max(...[0, 1].flatMap((c) => F.map((f, k) => Math.abs(db(amp(y[c], f * r) / level(c, k))))));
  check(`speed ${speed}, pitch ${pitch}: right length, every note in tune and at its level on both sides`, y[0].length === Math.round(8 * SR / speed) && off < 0.6, `worst note ${off.toFixed(2)} dB off`);
});
part(() => {
  const hiss = make(5, () => 0.2 * rnd());
  const lost = [0.8, 1.05, 1.5].map((speed) => { const y = run(hiss, { speed }); return db(rms(y[0], SR, y[0].length - SR / 2) / rms(hiss[0])); });
  check("airy sound keeps its level at any speed", lost.every((v) => Math.abs(v) < 1), lost.map((v) => v.toFixed(2)).join(", ") + " dB");
});
part(() => {
  const hits = make(8, (t, i) => { const k = i % 24000; return 0.05 * sin(330, t) + (k < 480 ? 0.8 * Math.exp(-k / 60) * rnd() : 0); });
  for (const speed of [0.8, 1.25]) {
    const [y] = run(hits, { speed }), per = 24000 / speed;
    let late = 0, wide = 0, k = 0;
    for (let c = 2 * per; c < y.length - 2 * per; c += per, k++) {
      const e = [];
      let s = 0, m = 0, acc = 0, a = null, b = null;
      for (let i = Math.round(c) - 4000; i < c + 4000; i++) { const v = y[i] * y[i]; if (v > 0.0036) { s += v; m += v * i; e.push([i, v]); } }
      for (const [i, v] of e) { acc += v; if (a == null && acc > 0.05 * s) a = i; if (b == null && acc > 0.95 * s) b = i; }
      late = Math.max(late, Math.abs(m / s - c) / SR * 1000); wide += (b - a) / SR * 1000;
    }
    check(`drum hits stay on the beat and sharp at speed ${speed}`, late < 2.5 && wide / k < 5, `at most ${late.toFixed(1)} ms off, ${(wide / k).toFixed(1)} ms wide`);
  }
});

// ---- tone
const one = (f, c) => db(amp(run(make(3, (t) => 0.2 * sin(f, t)), c)[0], f) / 0.2);
part(() => check("bass, middle and treble each change their own range", [[50, { bass: 6 }, 6], [4000, { bass: 6 }, 0], [1000, { mid: 6 }, 6], [60, { mid: 6 }, 0], [14000, { high: 6 }, 6], [200, { high: 6 }, 0], [50, { bass: -12 }, -12], [14000, { high: -12 }, -12]].every(([f, c, w]) => Math.abs(one(f, c) - w) < 0.4)));

// ---- drums and bass line
part(() => {
  // made-up instruments, and how much of each is in the result (least squares over all of them at once)
  const secs = 9, N = secs * SR, st = {}, put = (name, t, len, f) => { const x = st[name] = st[name] || new Float32Array(N), o = Math.round(t * SR); for (let i = 0; i < len * SR && o + i < N; i++) x[o + i] += f(i / SR, i); };
  const roots = [55, 65.4, 49, 73.4], chords = [[220, 261.6, 329.6], [261.6, 329.6, 392], [196, 246.9, 293.7], [293.7, 349.2, 440]];
  for (let b = 0; b < secs * 2; b++) {
    let ph = 0, low = 0;
    put("kick", b / 2, 0.3, (t) => { ph += 2 * Math.PI * (48 + 90 * Math.exp(-t / 0.03)) / SR; return 0.5 * Math.sin(ph) * Math.exp(-t / 0.09); });
    if (b % 2) put("snare", b / 2, 0.2, (t) => { low += 0.5 * (rnd() - low); return (0.22 * low + 0.1 * sin(190, t)) * Math.exp(-t / 0.05); });
    for (const h of [0, 0.25]) { let was = 0; put("hats", b / 2 + h, 0.06, (t) => { const w = rnd(), v = w - was; was = w; return 0.05 * v * Math.exp(-t / 0.015); }); }
    for (const h of [0, 0.25]) { const f = roots[(b >> 2) % 4] * (h && b % 2 ? 1.5 : 1); put("bass", b / 2 + h, 0.23, (t) => 0.22 * Math.min(1, t * 160, (0.23 - t) * 80) * (sin(f, t) + 0.35 * sin(2 * f, t) + 0.15 * sin(3 * f, t))); }
    if (b % 4 === 0) for (const f of chords[(b >> 2) % 4]) put("chords", b / 2, 2, (t) => { let v = 0; for (let k = 1; k < 7; k++) v += Math.sin(2 * Math.PI * f * k * t + k) / k; return 0.05 * Math.min(1, t * 32, (2 - t) * 32) * v; });
  }
  const names = Object.keys(st), whole = [0, 1].map(() => Float32Array.from({ length: N }, (_, i) => names.reduce((a, k) => a + st[k][i], 0)));
  const dot = (x, y) => { let s = 0; for (let i = SR; i < N - SR; i++) s += x[i] * y[i]; return s; };
  const parts = (chain) => {
    const y = run(whole, chain)[0], m = names.length, A = names.map((p) => names.map((q) => dot(st[p], st[q]))), v = names.map((p) => dot(st[p], y));
    for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) { const f = A[j][i] / A[i][i]; for (let k = i; k < m; k++) A[j][k] -= f * A[i][k]; v[j] -= f * v[i]; }
    for (let i = m - 1; i >= 0; i--) { for (let k = i + 1; k < m; k++) v[i] -= A[i][k] * v[k]; v[i] /= A[i][i]; }
    return Object.fromEntries(names.map((k, i) => [k, db(Math.abs(v[i]))]));
  };
  const text = (g) => names.map((k) => `${k} ${g[k].toFixed(1)}`).join(", "), d = parts({ drums: 9 }), b = parts({ bline: 9 }), q = parts({ drums: -9 });
  check("drums +9 dB lifts the drums and little else", d.kick > 6 && d.snare > 6 && d.hats > 6 && d.bass < 3 && d.chords < 3, text(d));
  check("bass line +9 dB lifts the bass, not the kick or the chords", b.bass > 6 && b.kick < 3.5 && b.snare < 3.5 && Math.abs(b.chords) < 1, text(b));
  check("drums -9 dB turns them down", q.kick < -4 && q.snare < -5 && q.hats < -6 && q.bass > -2 && q.chords > -2, text(q));
  const both = { drums: 6, bline: 4 }, full = run(whole, both), off = Math.round(4.3 * SR), part = run(whole, both, { off });
  check("the same with other chunk sizes and from the middle", diff(full[0], run(whole, both, { chunk: 7919 })[0]) < 1e-6 && part[0].length === N - off && diff(full[1], part[1], off) * 32768 < 0.5, `${(diff(full[1], part[1], off) * 32768).toFixed(3)} steps`);
});

// ---- noise and hum
const tune = (t) => { if (t < 3 || t > 11) return 0; const k = Math.floor(t * 2), e = Math.exp(-((t * 2) % 1) * 2); return e * (0.2 * sin(220 * Math.pow(2, (k * 7 % 12) / 12), t) + 0.1 * sin(1760 * Math.pow(2, (k * 5 % 12) / 12), t)); };
const clean = make(14, tune), noisy = clean.map((x) => x.map((v) => v + 0.004 * rnd()));
const envOf = (x) => Float32Array.from({ length: x.length / 480 | 0 }, (_, k) => rms(x, k * 480, k * 480 + 480) ** 2);
const learn = (x, ranges) => { const N = new D.Noise(SR); for (const r of ranges) N.push(x.map((c) => c.slice(r.a * SR, r.b * SR))); return N.result(); };
const spots = D.quietSpots(envOf(noisy[0]), 0.01, 0, 14);
check("finds the quiet moments", spots && spots.ranges.every((r) => r.b <= 3.1 || r.a >= 10.9) && Math.abs(spots.level + 52.7) < 1.5, spots && spots.ranges.map((r) => `${r.a.toFixed(1)}-${r.b.toFixed(1)} s`).join(", "));
check("a song that never gets quiet has none", D.quietSpots(envOf(chord[0]), 0.01, 0, 8) === null);
{
  // steady hiss that fades to nothing at the end: the last, quietest part of the fade isn't the noise to learn
  const s = D.quietSpots(envOf(noisy[0].map((v, i) => v * Math.min(1, (14 * SR - i) / (2 * SR)))), 0.01, 0, 14);
  check("a fade-out isn't mistaken for the noise level", s && s.level > -56, s && s.level.toFixed(1) + " dB");
}
check("knows the level of noise running under a recording", Math.abs(D.noiseFloor(envOf(noisy[0]), 0.01) + 52.7) < 1.5);
{
  const soft = make(14, (t, i) => tune(t) + (t < 3 ? 0.012 * (1 + 0.5 * Math.sin(t * 9)) * sin(330, t) : 0) + 1e-4 * rnd()); // a quiet, moving passage
  check("quiet music isn't taken for noise, and a recording with real silence has none", D.noiseFloor(envOf(soft[0]), 0.01) < -65 === true && D.noiseFloor(envOf(clean[0]), 0.01) === null,
    `${D.noiseFloor(envOf(soft[0]), 0.01)}`);
  const only = make(12, (t) => (t < 4 ? 0.012 * (1 + 0.5 * Math.sin(t * 9)) * sin(330, t) : tune(t)));
  check("the same without any noise under it", D.noiseFloor(envOf(only[0].subarray(0, 10 * SR)), 0.01) === null);
}
const noise = learn(noisy, spots.ranges);
check("steady noise looks like noise, music doesn't", noise.flat > 0.8 && learn(clean, [{ a: 5, b: 8 }]).flat < 0.5);
for (const [nr, want] of [[30, 10], [100, 24]]) part(() => {
  const [y] = run(noisy, { nr, noise: noise.power }), a = 4 * SR, b = 10.5 * SR, err = (x) => rms(x.map((v, i) => v - clean[0][i]), a, b);
  check(`noise cleanup at ${nr} %: noise drops, music stays`, db(rms(y, SR / 2, 2.5 * SR) / rms(noisy[0], SR / 2, 2.5 * SR)) < -want && Math.abs(db(rms(y, a, b) / rms(clean[0], a, b))) < 0.1 && db(err(y) / err(noisy[0])) < -6,
    `${db(rms(y, SR / 2, 2.5 * SR) / rms(noisy[0], SR / 2, 2.5 * SR)).toFixed(1)} dB between songs, ${db(err(y) / err(noisy[0])).toFixed(1)} dB under the music`);
});
part(() => {
  const y = run(clean.map((x) => x.map((v, i) => v + 0.01 * sin(60, i / SR) + 0.005 * sin(180, i / SR))), { hum: 60 })[0];
  check("hum and its overtones go, a bass note near it stays", db(amp(y, 60) / 0.01) < -30 && db(amp(y, 180) / 0.005) < -30 && one(65.4, { hum: 60 }) > -1);
});

// ---- how it fits together
const all = { nr: 60, noise: noise.power, hum: 60, speed: 1.2, pitch: 2, bass: 4, high: -3 }, still = { nr: 60, noise: noise.power, hum: 50, bass: 4 };
part(() => check("chunk size makes no difference", diff(run(noisy, all, { chunk: 48000 })[0], run(noisy, all, { chunk: 7919 })[0]) < 1e-6));
part(() => {
  const full = run(noisy, still), off = Math.round(6.3 * SR), part = run(noisy, still, { off });
  check("starting in the middle matches the full render", part[0].length === full[0].length - off && diff(full[0], part[0], off) * 32768 < 0.5, `${(diff(full[0], part[0], off) * 32768).toFixed(3)} steps`);
  const f2 = run(noisy, all), o2 = Math.round(5 * SR), p2 = run(noisy, all, { off: o2 });
  check("same place and level when the speed is changed too", p2[0].length === f2[0].length - o2 && Math.abs(db(rms(p2[0], 0, 2 * SR) / rms(f2[0], o2, o2 + 2 * SR))) < 0.2);
});
part(() => check("mono works", run([noisy[0]], all).length === 1 && Math.abs(db(rms(run([noisy[0]], { speed: 1.2 })[0]) / rms(noisy[0]))) < 0.2));
part(() => {
  const x = make(4, () => 0.5), y = run(x, { bass: 0.001 }, { pre: [2 * SR] })[0];
  check("joins inside a part are click-free before the effects", Math.abs(y[2 * SR]) < 0.01 && Math.abs(y[2 * SR - 1200] - 0.5) < 0.01 && Math.abs(y[2 * SR + 1200] - 0.5) < 0.01);
});
for (const [name, c] of Object.entries({ "tone and noise cleanup": { nr: 50, noise: noise.power, bass: 9, high: 6 }, "pitch up and more bass": { pitch: 7, bass: 9 }, "pitch down": { pitch: -7 }, speed: { speed: 0.8 } })) part(() => {
  const y = run(noisy, c, { limit: true, gain: D.dbToGain(D.matchDb(measure(noisy, { chain: c, n: noisy[0].length }))) });
  const got = measure(y), pk = Math.max(...y.map((x) => x.reduce((a, v) => Math.max(a, Math.abs(v)), 0)));
  check(`volume matching lands on target after ${name}`, Math.abs(got + 14) < 0.5 && db(pk) < -0.999, `${got.toFixed(2)} LUFS, peak ${db(pk).toFixed(2)} dB`);
});
check("settings that do nothing are no effects", !D.hasFilters({ nr: 50, speed: 1 }) && !D.hasFilters(null) && !D.hasSpeed({ speed: 1, pitch: 0 }) && D.outSamples(1000, null) === 1000);

console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
