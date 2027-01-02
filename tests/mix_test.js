// Checks the mix (app/mix.js) and the beat finder it leans on.
// Run: node tests/mix_test.js   or in parts side by side: node tests/mix_test.js 1/4 (then 2/4, 3/4 and 4/4)
"use strict";
const D = require("../app/dsp.js"), M = require("../app/mix.js"), Demo = require("../app/demo.js");
const [PART, PARTS] = (process.argv[2] || "1/1").split("/").map(Number);
let failed = 0, turn = 0;
const waits = [], part = (run) => { if (turn++ % PARTS === PART - 1) waits.push(run); };
const check = (name, ok, info) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? ": " + info : ""}`); };
const SR = M.SR, db = (x) => 20 * Math.log10(x + 1e-12), near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const cat = (list) => { const o = new Float32Array(list.reduce((a, x) => a + x.length, 0)); let p = 0; for (const x of list) { o.set(x, p); p += x.length; } return o; };

// three recordings: two noisy ones with notes in them, and a plain tone
const make = (secs, f) => { const n = Math.round(secs * SR); return [0, 1].map((c) => Float32Array.from({ length: n }, (_, i) => f(i / SR, c))); };
const sin = (f, t) => Math.sin(2 * Math.PI * f * t);
const recs = {
  a: make(16, (t, c) => 0.12 * sin(220 + 40 * Math.floor(t), t) + 0.08 * (rnd() - 0.5) * (1 + c)),
  b: make(12, (t) => 0.1 * sin(330 + 55 * Math.floor(t * 2), t) + 0.05 * (rnd() - 0.5)),
  tone: make(10, (t) => 0.2 * sin(200, t)),
};
const recLen = (r) => recs[r][0].length / SR;
const read = async (p, o, len) => recs[p.rec].map((x) => { const y = new Float32Array(len), a = p.seg.a + o; y.set(x.subarray(Math.max(0, a), Math.max(0, Math.min(p.seg.b, a + len)))); return y; });
async function play(mix, opt = {}) {
  const jb = M.job(mix, { recLen, edge: opt.edge || 0 }), out = [[], []];
  if (opt.limit === false) jb.limit = false;
  for await (const b of M.render(jb, D.pageHost(), { read, like: (p) => M.alike(p, read) }, opt)) b.forEach((x, c) => out[c].push(x));
  return Object.assign(out.map(cat), { jb });
}
// a mix with pieces: [track number, recording, a, b, at, more]
const mixOf = (...pieces) => { const m = M.create(); for (const [t, rec, a, b, at, more] of pieces) { while (m.tracks.length < t) M.addTrack(m); M.put(m, { track: m.tracks[t - 1].id, rec, a, b, at, ...more }); } return m; };
const where = (m, track = 1) => M.on(m, m.tracks[track - 1].id).map((c) => `${c.rec} ${+c.a.toFixed(3)}-${+c.b.toFixed(3)} @${+c.at.toFixed(3)}`).join(", ");
const legal = (m) => m.tracks.every((t) => { const l = M.on(m, t.id); return l.every((c, i) => { const p = l[i - 1], q = l[i + 1]; return c.at >= -1e-9 && c.b - c.a > 0 && c.a >= -1e-9 && c.b <= recLen(c.rec) + 1e-9 && (!p || (p.at < c.at && M.endOf(p) < M.endOf(c) + 1e-6)) && (!p || !q || M.endOf(p) <= q.at + 2.1e-3); }); });

/* ------------------------------------------------------------ what plays */
part(async () => {
  const m = mixOf([1, "a", 1, 7, 0, { line: [{ t: 1, v: .65 }, { t: 5, v: .5 }] }],
    [1, "b", 2, 7, 5], [1, "a", 7, 9, 10], [2, "tone", 0, 10, 0]);
  m.soft = 0;
  M.addCue(m, "Kick", 4, "lock", new Set([m.clips[0].id]));
  const before = structuredClone(m), original = await play(m), mark = { track: 1, t0: 3, t1: 7 };
  const alone = await play(mixOf([2, "tone", 0, 10, 0]));
  check("silence needs highlighted audio", !M.silenceAction(m, null) && !M.silenceAction(m, { track: 2, t0: 10, t1: 12 }));
  M.silenceStretch(m, mark);
  check("only the marked track changes, with no ripple or cue movement", !M.conflict(m) && where(m) === where(before)
    && JSON.stringify(m.clips[3]) === JSON.stringify(before.clips[3]) && M.lengthOf(m) === 12 && M.silenceAction(m, mark) === "restore");
  const full = await play(m, { block: 8192 }), partial = await play(m, { from: 4*SR, to: 7*SR });
  check("only track 2 plays in both channels across a silenced crossfade", [0,1].every(i =>
    same(full[i].subarray(3*SR,7*SR), alone[i].subarray(3*SR,7*SR)) && same(partial[i], alone[i].subarray(4*SR,7*SR))));
  check("audio on either side is unchanged outside the click tapers", [0,1].every(i =>
    same(full[i].subarray(0,3*SR-240), original[i].subarray(0,3*SR-240)) && same(full[i].subarray(7*SR+240), original[i].subarray(7*SR+240))));
  M.silenceStretch(m, { track: 1, t0: 4, t1: 5 }, true);
  check("restore can reopen just part of a silent section", m.clips[0].silences.length === 2 && M.silenceAction(m, mark) === "silence");
  M.silenceStretch(m, mark);
  M.silenceStretch(m, mark, true);
  check("restore preserves volume points, locks and original clip data", JSON.stringify(m) === JSON.stringify(before));
  const fast = mixOf([1, "a", 2, 10, 0, { fx: { speed: 2 } }], [1, "b", 3, 6, 4]);
  M.silenceStretch(fast, { track: 1, t0: 1, t1: 4 });
  M.split(fast, fast.clips[0].id, 2);
  const rendered = await play(fast);
  check("speed changes, seamless splits and join lead-ins respect the highlight", rendered[0].subarray(SR,4*SR).every(v => !v)
    && rms(rendered[0], 0, SR/2) > .01 && rms(rendered[0], 5*SR) > .01);
  M.silenceStretch(fast, { track: 1, t0: 0, t1: 8 });
  const tail = await play(fast);
  check("silencing the entire track retains its full duration", tail[0].length === 7*SR && tail.every(ch => ch.every(v => !v)));
});

part(async () => {
  const original = mixOf([1, "a", 1, 7, 0, { fx: { fi: .1, fo: .8 } }], [1, "b", 3, 8, 6, { fx: { fi: .5, fo: .4 } }], [1, "a", 9, 12, 11]);
  const draft = M.sequence(original, 1), [p, c, z] = draft.clips, base = { p: { ...p }, c: { ...c } };
  const change = (gap, hold) => M.transition(draft, 0, base, gap, hold, { b: 16 }, { a: 0 });
  change(-1, true);
  check("fixed hit pulls earlier audio into the blend", c.a === 2 && c.at === 5 && M.toMix(c, 3) === 6 && z.at === 11);
  check("replace facing fades only", p.fx.fi === .1 && !("fo" in p.fx) && !("fi" in c.fx) && c.fx.fo === .4);
  const preview = await play(draft.mix, { from: 4*SR, to: 8*SR }), full = await play(draft.mix);
  check("transition preview matches full render", same(preview[0], full[0].subarray(4*SR,8*SR)));
  change(.5, true);
  const pause = await play(draft.mix);
  check("half-second pause before the original hit", pause[0].subarray(5.5*SR,6*SR).every(v => v === 0) && c.a === 3 && c.at === 6 && z.at === 11);
  change(0, true);
  check("hard cut restores the original timing", p.b === 7 && M.lengthOf(draft.mix) === 14 && c.at === 6);
  change(-2, false);
  check("standard blend shortens the sequence", M.lengthOf(draft.mix) === 12 && z.at === 9 && M.edges(draft.mix).get(p.id).out.len === 2);
  check("preview leaves original intact", original.clips[0].fx.fo === .8 && original.clips[1].at === 6 && original.clips[2].at === 11);
  for (const [gap, hold] of [[-4,true],[-3,false],[7,true]]) {
    const was = JSON.stringify(draft);
    let blocked = false;
    try { change(gap,hold); } catch { blocked = true; }
    check("reject unavailable audio or excessive overlap without changing the draft", blocked && was === JSON.stringify(draft));
  }
  c.b = c.a + .4;
  check("shortening a clip limits the blend", M.arrange(draft) && near(draft.gaps[0], -.2) && legal(draft.mix));
  const multi = mixOf([1, "a", 0, 10, 0, {fx:{speed:2}}], [1, "b", 1, 6, 5, {fx:{speed:.5}}], [2, "tone", 0, 3, 4]);
  const seq = M.sequence(multi, 1), [x,y] = seq.clips;
  M.transition(seq, 0, {p:x, c:y}, -1, true, {b:16}, {a:0});
  check("preserve the beat across playback speeds and leave other tracks alone", M.toMix(y,1) === 5 && y.a === .5 && where(seq.mix,2) === where(multi,2));
  multi.tracks[1].gain = -4;
  const flat = M.sequence(multi, 1, true);
  check("layered clips arranged by start with volume preserved", where(flat.mix) === "a 0-10 @0, tone 0-3 @5, b 1-6 @8" && flat.clips[1].fx.gain === -4 && legal(flat.mix));
  multi.tracks[1].mute = true;
  let blocked = false;
  try { M.sequence(multi, 1, true); } catch { blocked = true; }
  check("combining layers cannot revive muted tracks", blocked);
});
part(async () => {
  const m = mixOf([1, "a", 0, 16, 0]), o = await play(m);
  check("one untouched piece comes out sample for sample", same(o[0], recs.a[0]) && same(o[1], recs.a[1]) && o.jb.plain && !o.jb.limit);
  const two = mixOf([1, "a", 2, 5, 1.25], [1, "b", 0, 4, 6.5], [2, "b", 0, 12, 20]), p = await play(two);
  const at = (t) => Math.round(t * SR), eq = (rec, from, t, secs, trim = 300) => same(p[0].subarray(at(t) + trim, at(t + secs) - trim), recs[rec][0].subarray(at(from) + trim, at(from + secs) - trim));
  check("every piece lands on its exact sample, with silence in between", p[0].length === at(32) && eq("a", 2, 1.25, 3) && eq("b", 0, 6.5, 4) && eq("b", 0, 20, 12, 0)
    && rms(p[0], 0, at(1.25)) === 0 && rms(p[0], at(4.25), at(6.5)) === 0 && rms(p[0], at(10.5), at(20)) === 0);
  const from = at(2.7), part2 = await play(two, { from });
  check("playing from the middle gives the same sound", same(part2[0], p[0].subarray(from)));
  check("and only as far as asked", (await play(two, { from, to: at(7) }))[0].length === at(7) - from);
});
part(async () => {
  // a split must not change a single sample, whatever the piece's settings
  for (const [name, more] of [["plain", {}], ["volume points and fades", { fx: { gain: -4, fi: 1, fo: 2 }, line: [{ t: 0, v: 0.7 }, { t: 3.3, v: 0.4 }, { t: 9, v: 0.9 }, { t: 14, v: 0.7 }] }],
    ["tone and drums", { fx: { bass: 5, high: -3, drums: 6 } }], ["speed and pitch", { fx: { speed: 1.15, pitch: 2 } }]]) {
    const whole = mixOf([1, "a", 1, 15, 0.5, more]), cut = JSON.parse(JSON.stringify(whole));
    for (const t of [3.21, 7.777, 10.4]) { const c = M.on(cut, cut.tracks[0].id).find((x) => x.at < t && M.endOf(x) > t); M.split(cut, c.id, t); }
    const x = await play(whole), y = await play(cut);
    check(`a split changes nothing, sample for sample: ${name}`, cut.clips.length === 4 && same(x[0], y[0]) && same(x[1], y[1]));
  }
});
part(async () => {
  // a layer comes in quietly, goes quietly, and leaves the one below alone
  const m = mixOf([1, "a", 0, 16, 0], [2, "b", 0, 9, 4]), base = await play(mixOf([1, "a", 0, 16, 0])), o = await play(m, { limit: false });
  const [c1, c2] = m.clips, e = M.edges(m), top = o[0].map((v, i) => v - base[0][i]), at = (t) => Math.round(t * SR), lev = (t) => db(rms(top, at(t), at(t + 0.2)) / rms(recs.b[0], at(t - 4), at(t - 3.8)));
  check("a layer rises over 3 s and sinks over 3 s", e.get(c2.id).in.kind === "soft" && e.get(c2.id).in.len === 3 && e.get(c2.id).out.kind === "soft" && lev(4) < -35 && Math.abs(lev(5.4) + 6) < 0.6 && Math.abs(lev(7.1)) < 0.01 && Math.abs(lev(9.6)) < 0.01 && lev(12.79) < -35,
    [4, 5.4, 7.1, 12.79].map((t) => lev(t).toFixed(1)).join(", ") + " dB");
  check("the music below keeps its level", e.get(c1.id).in.kind === "plain" && e.get(c1.id).out.kind === "plain" && rms(top, 0, at(4)) === 0 && rms(top, at(13), at(16)) === 0);
  const kind = (f, id = c2.id, side = "in") => { const n = JSON.parse(JSON.stringify(m)); f(n); const x = M.edges(n).get(id)[side]; return x.kind + " " + x.len; };
  check("its own fade, another length, or none", kind((n) => { n.clips[1].fx = { fi: 0.5 }; }) === "own 0.5" && kind((n) => { n.soft = 8; }) === "soft 4.5" && kind((n) => { n.soft = 0; }) === "plain 0" && kind((n) => { n.clips[1].fx = { fi: 0 }; }) === "own 0");
  check("nothing below, nothing to blend with", kind((n) => { n.tracks[0].mute = true; }) === "plain 0" && kind((n) => { n.tracks[1].solo = true; }) === "plain 0" && kind((n) => { n.clips[1].at = 16; }) === "plain 0");
  const j = mixOf([1, "a", 0, 6, 0], [1, "b", 3, 9, 6], [2, "tone", 0, 10, 1]);
  check("a cut under a layer stays a cut", M.edges(j).get(j.clips[0].id).out.kind === "join" && M.edges(j).get(j.clips[1].id).in.kind === "join" && M.edges(j).get(j.clips[1].id).out.kind === "plain");
});
part(async () => {
  // overlapping pieces on one track, and pieces that touch
  const lev = (x, t) => rms(x, Math.round(t * SR), Math.round((t + 0.25) * SR)), steady = (x, a, b, want) => { let w = 0; for (let t = a; t < b; t += 0.25) w = Math.max(w, Math.abs(db(lev(x, t) / want))); return w; };
  recs.h1 = make(12, () => 0.3 * (rnd() - 0.5)); recs.h2 = make(12, () => 0.3 * (rnd() - 0.5));
  const o = await play(mixOf([1, "h1", 0, 10, 0], [1, "h2", 1, 11, 6])), want = rms(recs.h1[0]);
  check("two pieces that overlap blend at a steady level: different music", o[0].length === 16 * SR && steady(o[0], 0.5, 15.5, want) < 0.5, `${steady(o[0], 0.5, 15.5, want).toFixed(2)} dB off at most`);
  const q = await play(mixOf([1, "h1", 0, 7, 0], [1, "h1", 4, 12, 4]));
  check("the same music on both sides", same(q[0].subarray(0, 4 * SR), recs.h1[0].subarray(0, 4 * SR)) && q[0].every((v, i) => Math.abs(v - recs.h1[0][i]) < 1e-6));
  const two = mixOf([1, "tone", 0, 3.00125, 0], [1, "tone", 4, 8, 3.00125]), t = (await play(two))[0]; // the tone jumps in the middle of a wave
  let step = 0;
  for (let i = SR; i < 6 * SR; i++) step = Math.max(step, Math.abs(t[i] - t[i - 1]));
  check("pieces that touch join without a click or a hole", step < 0.2 * 2 * Math.PI * 200 / SR * 1.3 && lev(t, 2.88) > 0.8 * 0.2 / Math.SQRT2 && t.length === Math.round(7.00125 * SR), `steepest ${step.toFixed(4)}`);
  const hush = mixOf([1, "tone", 0, 3, 0], [1, "tone", 4, 8, 3, { fx: { fi: 2 } }], [1, "tone", 0, 2, 7, { fx: { gain: -6 } }]), u = (await play(hush))[0];
  step = 0;
  for (let i = SR; i < u.length - SR; i++) step = Math.max(step, Math.abs(u[i] - u[i - 1]));
  check("nor when one of them has a fade of its own", step < 0.03, `steepest ${step.toFixed(4)}`);
});

/* --------------------------------------------------------------- editing */
part(async () => {
  const abc = () => mixOf([1, "a", 0, 4, 0], [1, "b", 0, 3, 4], [1, "a", 8, 13, 7], [2, "b", 5, 9, 6]), t1 = (m) => m.tracks[0].id;
  let m = abc();
  M.remove(m, [m.clips[1].id], true);
  check("deleting a piece closes the gap, on its own track only", where(m) === "a 0-4 @0, a 8-13 @4" && where(m, 2) === "b 5-9 @6", where(m));
  m = abc(); M.remove(m, [m.clips[1].id], false);
  check("or leaves it open", where(m) === "a 0-4 @0, a 8-13 @7");
  // Pieces after a gap were put there on purpose, on the beat of something on another track: they stay.
  const loose = () => mixOf([1, "a", 0, 4, 0], [1, "b", 0, 3, 4], [1, "a", 8, 10, 7], [1, "b", 5, 9, 11], [1, "a", 1, 2, 30]);
  m = loose(); M.remove(m, [m.clips[1].id], true);
  check("what comes after a gap stays where it is", where(m) === "a 0-4 @0, a 8-10 @4, b 5-9 @11, a 1-2 @30", where(m));
  m = loose(); M.remove(m, [m.clips[2].id], true);
  check("and nothing moves when nothing was joined to it", where(m) === "a 0-4 @0, b 0-3 @4, b 5-9 @11, a 1-2 @30", where(m));
  m = loose(); { const c = m.clips[1], was = { at: c.at, end: M.endOf(c) }; c.fx = { speed: 0.5 }; M.settle(m, c.id, was, true); }
  check("unless it would be run over", where(m) === "a 0-4 @0, b 0-3 @4, a 8-10 @10, b 5-9 @12, a 1-2 @30", where(m));
  m = loose(); { const c = m.clips[3], was = { at: c.at, end: M.endOf(c) }; M.trim(m, c.id, "a", 6, 12); M.settle(m, c.id, was, true); }
  check("a layer that's trimmed at the front stays in time", where(m).includes("b 6-9 @12"), where(m));
  m = loose(); M.cutStretch(m, t1(m), 8, 10, true);
  check("a stretch that ends in a gap doesn't pull in what comes after it", where(m) === "a 0-4 @0, b 0-3 @4, a 8-9 @7, b 5-9 @11, a 1-2 @30", where(m));
  m = abc();
  let b = M.cutStretch(m, t1(m), 2, 8, true);
  check("cutting a stretch across three pieces", where(m) === "a 0-2 @0, a 9-13 @2" && b.len === 6 && b.clips.map((c) => `${c.rec} ${c.a}-${c.b} @${c.at}`).join() === "a 2-4 @0,b 0-3 @2,a 8-9 @5", where(m));
  M.paste(m, b, 2, t1(m), true);
  check("pasting it back puts everything where it was", where(m) === "a 0-2 @0, a 2-4 @2, b 0-3 @4, a 8-9 @7, a 9-13 @8" && same((await play(m))[0], (await play(abc()))[0]), where(m));
  m = abc(); b = M.copyStretch(m, t1(m), 1, 2.5); M.paste(m, b, 5, t1(m), true);
  check("pasting into the middle of a piece makes room", where(m) === "a 0-4 @0, b 0-1 @4, a 1-2.5 @5, b 1-3 @6.5, a 8-13 @8.5", where(m));
  m = abc(); M.paste(m, b, 5, t1(m), false);
  check("or goes to a free track", where(m) === where(abc()) && where(m, 3) === "a 1-2.5 @5", where(m, 3));
  m = abc(); b = M.board(m, [m.clips[1], m.clips[3]]); M.paste(m, b, 20, t1(m), true);
  check("pieces from two tracks stay together", where(m).endsWith("b 0-3 @20") && where(m, 2).endsWith("b 5-9 @22"));
  m = abc(); b = M.cutStretch(m, t1(m), 12, 15, true); m = mixOf([1, "a", 0, 2, 0], [1, "a", 5, 7, 6]);
  const none = M.cutStretch(m, t1(m), 3, 5, true);
  check("cutting out silence just moves the rest up", b === null && none === null && where(m) === "a 0-2 @0, a 5-7 @4", where(m));
  // where two pieces blend, a cut keeps one of them on each side
  m = mixOf([1, "a", 0, 8, 0], [1, "b", 0, 8, 6]); M.cutStretch(m, t1(m), 7, 9, true);
  check("cutting through a blend", where(m) === "a 0-7 @0, b 3-8 @7" && legal(m), where(m));
  m = mixOf([1, "a", 0, 6, 0], [1, "b", 0, 6, 5], [1, "a", 8, 14, 10]); M.remove(m, [m.clips[1].id], true);
  check("neighbours of a deleted piece blend as it did", where(m) === "a 0-6 @0, a 8-14 @5", where(m));
});
part(async () => {
  const pair = () => mixOf([1, "a", 0, 5, 0], [1, "b", 1, 7, 5], [1, "a", 8, 12, 11]), t1 = (m) => m.tracks[0].id;
  const trimmed = (side, t, close, k = 1) => { const m = pair(), c = m.clips[k], was = { at: c.at, end: M.endOf(c) }; M.trim(m, c.id, side, t, recLen(c.rec)); M.settle(m, c.id, was, close); return m; };
  check("trimming either end, closing the gap", where(trimmed("b", 5, true)) === "a 0-5 @0, b 1-5 @5, a 8-12 @9" && where(trimmed("a", 3, true)) === "a 0-5 @0, b 3-7 @5, a 8-12 @9", where(trimmed("a", 3, true)));
  check("or not", where(trimmed("b", 5, false)) === "a 0-5 @0, b 1-5 @5, a 8-12 @11" && where(trimmed("a", 3, false)) === "a 0-5 @0, b 3-7 @7, a 8-12 @11");
  check("making a piece longer pushes the next one on", where(trimmed("b", 9, true)) === "a 0-5 @0, b 1-9 @5, a 8-12 @13" && legal(trimmed("b", 11, false)) && legal(trimmed("a", 0, false)));
  check("a piece can't grow past its recording or shrink to nothing", (() => { const m = mixOf([1, "b", 2, 5, 4]), c = m.clips[0]; M.trim(m, c.id, "b", 99, 12); const e = c.b; M.trim(m, c.id, "a", -9, 12); const s = [c.a, c.at].join(); M.trim(m, c.id, "a", 99, 12); return e === 12 && s === "0,2" && near(M.lenOf(c), M.SHORT); })());
  let m = pair(); M.move(m, [m.clips[2].id], 3, 1);
  check("moving a piece to another track", where(m, 2) === "a 8-12 @14" && where(m) === "a 0-5 @0, b 1-7 @5");
  m = pair(); M.move(m, [m.clips[2].id], 1, 2);
  check("moving it below the last track makes a new one", m.tracks.length === 3 && where(m, 3) === "a 8-12 @12" && legal(m), where(m, 3));
  m = pair(); M.move(m, [m.clips[2].id], -5.5, 0);
  check("dropped on top of another piece it goes to the next free track", where(m, 2) === "a 8-12 @5.5" && legal(m), where(m, 2));
  m = pair(); M.move(m, [m.clips[2].id], -1.5, 0);
  check("dropped partly over one, the two blend", where(m) === "a 0-5 @0, b 1-7 @5, a 8-12 @9.5" && M.edges(m).get(m.clips[2].id).in.kind === "blend");
  m = pair(); M.put(m, { track: m.tracks[1].id, rec: "b", a: 0, b: 12, at: 0 }); M.move(m, [m.clips[0].id, m.clips[1].id], 1, 1);
  check("several pieces move as one block", where(m, 3) === "a 0-5 @1, b 1-7 @6" && m.tracks.length === 3, where(m, 3));
  m = pair(); M.move(m, [m.clips[0].id, m.clips[1].id, m.clips[2].id], -4, -3);
  check("nothing starts before zero or above the first track", where(m) === where(pair()));
  // speed changes how long a piece is, and what follows makes room
  m = pair(); { const c = m.clips[1], was = { at: c.at, end: M.endOf(c) }; c.fx = { speed: 0.5 }; M.settle(m, c.id, was, true); }
  check("a slower piece pushes the rest on", near(m.clips[2].at, 17) && near(M.toRec(m.clips[1], 9), 3) && near(M.toMix(m.clips[1], 3), 9));
});
// random editing: the rules hold whatever people do. The last three starting points once found a mistake.
for (const from of [77, 855265, 2383632, 8283287]) part(async () => {
  seed = from;
  let bad = "", ops = 0;
  for (let round = 0; round < 40 && !bad; round++) {
    const m = mixOf([1, "a", 0, 16, 0], [1, "b", 0, 12, 16], [2, "a", 3, 9, 5]);
    let b = null;
    for (let k = 0; k < 40 && !bad; k++, ops++) {
      const c = m.clips[Math.floor(rnd() * m.clips.length)], T = rnd() * M.lengthOf(m), close = rnd() < 0.5, tr = m.tracks[Math.floor(rnd() * m.tracks.length)].id, op = Math.floor(rnd() * 9), was = c && { at: c.at, end: M.endOf(c) };
      if (op === 0 && c) M.split(m, c.id, c.at + rnd() * M.lenOf(c));
      else if (op === 1 && c && m.clips.length > 3) M.remove(m, [c.id], close);
      else if (op === 2) b = M.cutStretch(m, tr, T, T + rnd() * 4, close) || b;
      else if (op === 3 && b && m.clips.length < 40) M.paste(m, b, T, tr, close);
      else if (op === 4 && c) M.move(m, m.clips.filter(() => rnd() < 0.2).map((x) => x.id).concat(c.id), (rnd() - 0.5) * 12, Math.round((rnd() - 0.5) * 4));
      else if (op === 5 && c) { M.trim(m, c.id, rnd() < 0.5 ? "a" : "b", rnd() * recLen(c.rec), recLen(c.rec)); M.settle(m, c.id, was, close); }
      else if (op === 6 && c) { c.fx = { speed: 0.5 + rnd() }; M.settle(m, c.id, was, close); }
      else if (op === 7 && c) M.addPoint(c, c.a + rnd() * (c.b - c.a), rnd());
      else if (op === 8) { const j = M.joinNear(m, T, m.tracks.map((t) => t.id)); if (j) M.setJoin(m, j[0], j[1], j[0].b + 4 * rnd() - 2, j[1].a + 4 * rnd() - 2, recLen); }
      const jb = M.job(m, { recLen, edge: 0.005 });
      if (!legal(m)) bad = `operation ${op} (${close ? "closing" : "leaving"} gaps) left pieces overlapping too much: ${m.tracks.map((_, i) => where(m, i + 1)).join(" / ")}`;
      else if (!jb.parts.every((p) => p.n > 0 && p.at >= 0 && p.seg.a >= 0 && Number.isInteger(p.at + p.n + p.seg.a + p.seg.b) && (!p.bi || p.bi.n <= p.n) && (!p.bo || p.bo.n <= p.n))) bad = `operation ${op} made a part the engine can't play`;
      else if (new Set(m.clips.map((x) => x.id)).size !== m.clips.length) bad = `operation ${op} gave two pieces the same id`;
    }
  }
  check("the rules hold through random editing", !bad, bad || `${ops} edits`);
});

/* ---------------------------------------------------------- volume points */
part(async () => {
  const m = mixOf([1, "a", 2, 12, 3]), c = m.clips[0], text = () => (c.line || []).map((p) => `${+p.t.toFixed(2)}:${+p.v.toFixed(2)}`).join(" ");
  const i = M.addPoint(c, 6, 0.3);
  check("the first point pins both ends", i === 1 && text() === "2:0.7 6:0.3 12:0.7", text());
  M.movePoint(c, 1, 99, -1); const far = text(); M.movePoint(c, 1, 5, 0.35);
  check("a point stays between its neighbours", far === "2:0.7 11.99:0 12:0.7" && text() === "2:0.7 5:0.35 12:0.7", far);
  const o = await play(m), lev = (t) => db(rms(o[0], Math.round((t - 0.05) * SR), Math.round((t + 0.05) * SR)) / rms(recs.a[0], Math.round((t - 1.05) * SR), Math.round((t - 0.95) * SR)));
  check("and is heard where the music is", Math.abs(lev(6) + 24) < 0.5 && Math.abs(lev(3.1)) < 0.6, `${lev(6).toFixed(1)} dB`);
  const d = M.split(m, c.id, 8); M.move(m, [d.id], 5, 1); M.trim(m, d.id, "a", 9, 16);
  check("after a split, a move and a trim it's still on the same music", near(D.lineAt(d.line, 9), 0.55) && near(D.lineAt(c.line, 5), 0.35) && !M.seen(d, d.line[1]));
  M.dropPoint(c, 1);
  check("without points the line is flat again", !c.line);
  M.rideStretch(c, 3, 5, -6);
  check("a marked stretch can be turned down, with slopes", near(db(D.lineGain(D.lineAt(c.line, 4))), -6, 0.01) && near(D.lineAt(c.line, 3), 0.7) && near(D.lineAt(c.line, 5.5), 0.7) && c.line.length === 6, text());
  M.rideStretch(c, 3.2, 4.8, 6);
  check("and turned up again", near(db(D.lineGain(D.lineAt(c.line, 4))), 0, 0.01), text());
});

/* ------------------------------------------------------- beats and joins */
const song = Demo.generate({ sampleRate: 22050 }), found = new Map();
function beatsOf(i) { // the beats of one demo song, in its own time
  if (!found.has(i)) { const s = song.truth[i], B = new D.Beats(22050); B.push(song.channels.map((x) => x.slice(Math.round(s.start * 22050), Math.round(s.end * 22050)))); found.set(i, { ...B.result(), T: 60 / Demo.PRESETS[i].bpm, dur: s.end - s.start }); }
  return found.get(i);
}
part(async () => {
  const F = require("../app/forms.js"), x = beatsOf(0), y = beatsOf(3);
  const mix = mixOf([1,"a",0,40,0],[1,"b",12,48,40]);
  const draft = M.sequence(mix,1);
  const result = F.suggestions(draft,0,x,y,{a:0,b:x.dur},{a:0,b:y.dur},[39.75,12.2]);
  check("Smart Merge distinguishes two steady tempos", Math.round(result.bpmA)===96 && Math.round(result.bpmB)===104 && !!result.tempo);
  check("beat, quiet and blend choices keep the original available", result.choices[0].draft===draft && result.choices.some(r=>/Beat|Eight-count/.test(r.label)) && result.choices.some(r=>r.label==="Quiet cut") && result.choices.some(r=>r.label==="One-beat blend"));
  const aligned = F.matchSpeed(draft,0,result.tempo.ratio);
  check("tempo match preserves pitch and original speed in the source", Math.abs(M.speedOf(aligned.clips[1])*result.bpmB-result.bpmA)<.001 && !aligned.clips[1].fx.pitch && !draft.clips[1].fx);
});
for (let i = 0; i < 5; i++) part(async () => {
  const s = Demo.PRESETS[i], f = beatsOf(i), all = [...f.beats].filter((t) => t > 3 && t < f.dur - 4), off = all.map((t) => Math.abs(t / f.T - Math.round(t / f.T)) * f.T), ok = off.filter((v) => v < 0.035).length, gap = s.breakdown ? 0.85 : 0.97;
  check(`finds the beat of "${s.title}"`, Math.abs(f.bpm - s.bpm) < 0.6 && ok / all.length >= 0.9 && ok >= gap * Math.floor((f.dur - 7) / f.T), `${f.bpm.toFixed(1)} beats a minute, ${ok} of ${all.length} within 35 ms`);
  // forty cuts anywhere in the song: does the join keep the bars going?
  seed = 11 + i;
  const cos = (t) => Math.abs(t - Math.round(t));
  let bars = 0, luck = 0, rough = 0, fine = 0;
  const from = Math.round(song.truth[i].start * 22050), listen = async (rec, a, n) => song.channels.map((x) => x.slice(from + a, from + a + n)), bar = f.T * 4, late = (j) => Math.abs((j.tb - j.ta) / bar - Math.round((j.tb - j.ta) / bar)) * bar * 1000;
  for (let q = 0; q < 40; q++) {
    const ta = 12 + rnd() * f.dur * 0.35, tb = ta + 12 + rnd() * (f.dur * 0.4 - 12), [j] = M.joins(f, f, ta, tb);
    if (j && cos((j.tb - j.ta) / f.T / 4) * 4 < 0.15 && Math.abs(j.ta - ta) < 2.7 && Math.abs(j.tb - tb) < 2.7) { bars++; rough += late(j); fine += late(await M.fineTune(j, { rec: "s" }, { rec: "s" }, listen, 22050)); }
    if (cos((tb - ta) / f.T / 4) * 4 < 0.15) luck++;
  }
  check(`and joins it on the bar`, bars >= (s.breakdown ? 28 : 36), `${bars} of 40 cuts, against ${luck} without help`);
  check("with the hits right on top of each other", fine / bars < 0.5, `${(fine / bars).toFixed(2)} ms off on average, ${(rough / bars).toFixed(1)} before lining them up`);
});
part(async () => {
  const noise = new D.Beats(22050), pad = new D.Beats(22050), n = 22050 * 30;
  noise.push([Float32Array.from({ length: n }, () => 0.2 * (rnd() - 0.5))]);
  pad.push([Float32Array.from({ length: n }, (_, i) => 0.1 * (sin(220, i / 22050) + sin(277, i / 22050)) * (0.7 + 0.3 * sin(0.11, i / 22050)))]);
  check("no beat in hiss or a held chord", noise.result().beats.length === 0 && pad.result().beats.length === 0);
  const f = beatsOf(1), whole = new D.Beats(22050), s = song.truth[1], ch = song.channels.map((x) => x.slice(Math.round(s.start * 22050), Math.round(s.end * 22050)));
  for (let o = 0; o < ch[0].length; o += 7001) whole.push(ch.map((x) => x.slice(o, o + 7001)));
  check("the same beats whatever the chunk size", same(whole.result().beats, f.beats));
  const x = noise.result(), [j] = M.joins(x, x, 10, 20);
  check("without a beat it still finds the best match", j && !j.beat && Math.abs(j.ta - 10) <= 2.6 && Math.abs(j.tb - 20) <= 2.6);
  const js = M.joins(f, beatsOf(4), 40, 30);
  check("between two songs too, with other choices to go through", js.length === 8 && js.every((v, i) => !i || v.cost >= js[i - 1].cost) && new Set(js.map((v) => v.ta.toFixed(2) + v.tb.toFixed(2))).size === 8);
});
part(async () => {
  // moving a join: both cuts move, the rest of the track follows, a blend keeps its length
  const m = mixOf([1, "a", 0, 8, 0], [1, "b", 2, 9, 8], [1, "a", 9, 12, 15]), [p, c, z] = m.clips;
  M.setJoin(m, p, c, 7.5, 3);
  check("a smoother join moves both cuts and what follows", where(m) === "a 0-7.5 @0, b 3-9 @7.5, a 9-12 @13.5", where(m));
  const w = mixOf([1, "a", 0, 8, 0], [1, "b", 2, 9, 6]); M.setJoin(w, w.clips[0], w.clips[1], 7.5, 4);
  check("a blend keeps its length, with its middle on the cut", where(w) === "a 0-8.5 @0, b 3-9 @6.5", where(w));
  check("knows which join is meant", M.joinOf(m, c.id)[0] === p && M.joinOf(m, p.id)[1] === c && M.joinNear(m, 13, [m.tracks[0].id])[1] === z && M.joinOf(mixOf([1, "a", 0, 3, 0], [1, "a", 0, 3, 4]), 3) === null);
  // snapping
  const beats = { a: Float64Array.from({ length: 32 }, (_, i) => 0.2 + i * 0.5), b: Float64Array.from({ length: 24 }, (_, i) => 0.35 + i * 0.5) }, s = mixOf([1, "a", 0, 10, 0], [2, "b", 0, 6, 12]), o = { skip: [s.clips[1].id], near: 0.2, beats: (r) => beats[r], playhead: 3.3 };
  const to = (at) => { const r = M.snapMove(s, s.clips[1], at, o); return r ? +r.at.toFixed(3) : null; };
  check("a dragged piece snaps to edges, the playhead and time zero", to(10.1) === 10 && to(3.9) === 4 && to(3.4) === 3.3 && to(0.05) === 0);
  check("a layer's beats fall in with the ones below", to(6.31) === 6.35 && to(6.7) === 6.85 && to(20) === null, `${to(6.31)}, ${to(6.7)}`);
  s.clips[1].fx = { speed: 1.25 };
  check("also when it plays at another speed", near((M.toMix({ ...s.clips[1], at: to(6.6) }, 0.35) - 0.2) % 0.5, 0, 0.002) || near((M.toMix({ ...s.clips[1], at: to(6.6) }, 0.35) - 0.2) % 0.5, 0.5, 0.002), String(to(6.6)));
  const edge = (t) => { const r = M.snapEdge(s, s.clips[0], t, { ...o, skip: [s.clips[0].id] }); return r ? +r.at.toFixed(3) : null; };
  check("an end that's dragged lands on a beat, a split too", edge(7.61) === 7.7 && edge(12.05) === 12 && near(M.onBeat(s.clips[0], 5.05, o.beats), 5.2) && M.onBeat(s.clips[0], 5.05, null) === 5.05);
});

(async () => {
  for (const run of waits) await run();
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exitCode = failed ? 1 : 0;
})();
