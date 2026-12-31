/* Musical form tools. Keep edits in normal mix time. Only practice uses a
   separate clock, and nothing from the rehearsal copy goes into History. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./mix.js"));
  else root.TBForms = factory(root.TBMix);
})(typeof self !== "undefined" ? self : globalThis, function (M) {
  "use strict";
  const { SR, speedOf, endOf, toMix, toRec, nearest } = M;

  // Require a consistent local pulse before proposing a tempo. Don't infer
  // a speed from isolated accents, drifting beats or the gap between songs.
  function pulse(beats, at, range = {a:0, b:Infinity}) {
    const gaps = [];
    for (let i = 1; i < beats.length; i++)
      if (beats[i] <= Math.min(range.b,at + 14) && beats[i-1] >= Math.max(range.a,at - 14)) gaps.push(beats[i] - beats[i-1]);
    if (gaps.length < 7) return 0;
    const mid = gaps.slice().sort((a,b) => a-b)[gaps.length >> 1];
    const good = gaps.filter((d) => Math.abs(d / mid - 1) < .06);
    if (good.length < .8 * gaps.length || mid < .23 || mid > 1.3) return 0;
    return 60 * good.length / good.reduce((sum,d) => sum+d,0);
  }
  function tempoMatch(left, right) {
    if (!left || !right) return null;
    const scale = [1, 2, .5].sort((a,b) => Math.abs(Math.log(left / right / a)) - Math.abs(Math.log(left / right / b)))[0];
    const ratio = left / (right * scale);
    return Math.abs(ratio-1) < .002 || ratio < .8 || ratio > 1.25 ? null : { ratio, scale };
  }
  const starts = new WeakMap();
  function countAt(mix, c, beats, i) {
    let start = nearest(beats,c.a), reset = -Infinity;
    if (beats[start] < c.a - .035) start++;
    for (const q of mix.cues || []) {
      if (!q.count || (q.clip != null && q.clip !== c.id)) continue;
      const time = M.cueTime(mix,q);
      if (time == null || time < c.at - .04 || time > endOf(c)) continue;
      const j = nearest(beats, toRec(c,time));
      if (time > reset && j <= i) { reset = time; start = j; }
    }
    // Broken beat runs restart at one, even in a long recording.
    if (!starts.has(beats)) {
      const run = new Uint32Array(beats.length);
      for (let j=2;j<beats.length;j++) run[j] = beats[j]-beats[j-1] > 1.7 * (beats[j-1]-beats[j-2]) ? j : run[j-1];
      starts.set(beats,run);
    }
    start = Math.max(start,starts.get(beats)[i] || 0);
    return ((i - start) % 8 + 8) % 8 + 1;
  }
  // Score the existing spectral candidates, favouring estimated groups of four
  // and eight. These are suggestions, never an assertion of the true meter.
  function suggestions(d, i, x, y, left, right, quiet) {
    const p = d.clips[i], c = d.clips[i+1], a = p.b, b = c.a;
    const bpmA = pulse(x.beats,a,left)*speedOf(p), bpmB = pulse(y.beats,b,right)*speedOf(c);
    const steady = !!(bpmA && bpmB);
    const lo = [Math.max(left.a, p.a + .2*speedOf(p)),right.a], hi = [left.b,Math.min(right.b,c.b - .2*speedOf(c))];
    const pool = M.joins(x,y,a,b,{lo,hi,count:24,reach:steady ? 4.5 : 2.6,turn:Math.round((c.fx?.pitch||0)-(p.fx?.pitch||0))});
    for (const r of pool) {
      if (!steady || !r.beat) continue;
      const u = countAt(d.mix,p,x.beats,nearest(x.beats,r.ta));
      const v = countAt(d.mix,c,y.beats,nearest(y.beats,r.tb));
      r.phrase = u === 1 && v === 1;
      r.cost -= r.phrase ? 1.6 : (u-1)%4 === 0 && (v-1)%4 === 0 ? .8 : u === v ? .3 : 0;
    }
    pool.sort((a,b) => a.cost - b.cost);
    const choices = [{label:"Original",draft:d}];
    function offer(ta,tb,gap,label) {
      if (ta < lo[0] || ta > hi[0] || tb < lo[1] || tb > hi[1]) return;
      const alt = structuredClone(d), l = alt.clips[i], r = alt.clips[i+1];
      l.b = ta; r.a = tb;
      try { M.transition(alt,i,{p:l,c:r},gap,false,left,right); } catch { return; }
      if (!M.conflict(alt)) choices.push({label,draft:alt});
    }
    if (steady) {
      const best = pool.find((r) => r.beat);
      if (best) {
        offer(best.ta,best.tb,0,best.phrase ? "Eight-count cut" : "Beat cut");
        const cross = 60 / bpmA;
        offer(best.ta,best.tb - cross*speedOf(c),-cross,"One-beat blend");
      } else {
        const u = x.beats.filter((t) => t >= a - 4.5 && t <= a).at(-1);
        const v = y.beats.find((t) => t >= b && t <= b + 4.5);
        if (u != null && v != null) offer(u,v,0,"Nearest beats");
      }
    }
    if (pool.length && !steady) offer(pool[0].ta,pool[0].tb,0,"Similar sound");
    offer(quiet[0],quiet[1],0,"Quiet cut");
    offer(a,b,-Math.min(.5,M.lenOf(p)/3,M.lenOf(c)/3),"Short blend");
    return { bpmA, bpmB, choices, tempo: tempoMatch(bpmA,bpmB) };
  }
  function matchSpeed(d,i,ratio) {
    const copy = structuredClone(d), c = copy.clips[i+1], speed = speedOf(c)*ratio;
    if (speed < .5 || speed > 2 || M.lenOf(c)/ratio < M.SHORT) return null;
    c.fx = {...c.fx, speed};
    if (M.arrange(copy) || M.conflict(copy.mix)) return null;
    return copy;
  }

  // Edges are in recording time. A millisecond step is heard in output time.
  function stepEdge(c, side, direction, step, beats) {
    const t = side ? c.a : c.b;
    if (step !== "beat") return t + direction * Number(step) * speedOf(c);
    let i = nearest(beats, t);
    if (i < 0) return null;
    if ((beats[i] - t) * direction <= .0005) i += direction;
    const next = beats[i];
    return next != null && Math.abs(next - t) <= 2 ? next : null;
  }
  function editEdge(d, index, side, time, range) {
    const alt = structuredClone(d), c = alt.clips[index + side];
    if (!Number.isFinite(time) || time < range.a - .00051 || time > range.b + .00051)
      throw Error("Enter a time within this song.");
    c[side ? "a" : "b"] = Math.max(range.a, Math.min(range.b, time));
    if (M.lenOf(c) < M.SHORT - 1e-8) throw Error("Keep at least 0.05 s of this song.");
    if (M.arrange(alt)) throw Error("That cut would shorten a crossfade. Reduce the overlap first.");
    const conflict = M.conflict(alt.mix);
    if (conflict) throw Error(conflict);
    return alt;
  }
  // Hear the actual clip and track processing without its overlap, other
  // layers, or the routine's final fade.
  function solo(mix, c, side) {
    const len = M.lenOf(c);
    return {
      mix: { ...mix, clips: [{ ...c, at: 0 }], endingFade: 0 },
      at: side ? 0 : Math.max(0, len - 5),
      to: side ? Math.min(5, len) : len
    };
  }

  function practice(mix, rate) {
    const copy = structuredClone(mix);
    copy.soft /= rate;
    if (copy.endingFade) copy.endingFade /= rate;
    for (const c of copy.clips) {
      c.at /= rate;
      c.fx = {...c.fx, speed: speedOf(c)*rate};
      for (const edge of ["fi","fo"]) if (c.fx[edge]) c.fx[edge] /= rate;
    }
    return copy;
  }
  // Use the ordinary mixer and limiter for effects. Generated one-shots use
  // deterministic noise, transients and frequency sweeps, with no remote assets.
  function effect(kind) {
    const length = Math.round(({ impact: .85, drum:.48, rise:1.6, sweep:.7, sword:.63, boom:2.2, thunder:3.8, whoosh:1.05 })[kind] * SR);
    let seed = 732, low = 0, phase = 0, rumble=0;
    const mono = Float32Array.from({length}, (_,i) => {
      const t = i / SR, u = i / length, noise = (seed = (16807*seed)%2147483647) / 1073741824 - 1;
      const drum = kind === "drum", rise = kind === "rise";
      low += (.025 + u*.35) * (noise-low);
      const freq = drum ? 64+140*Math.exp(-35*t) : 44+96*Math.exp(-22*t);
      phase += 2*Math.PI*freq/SR;
      const transient = (.6*Math.sin(phase) + .2*noise*Math.exp(-120*t) + (drum ? 0 : .32*low))*Math.exp(-(drum?11:6)*t);
      const air = (rise ? u*u : Math.sin(Math.PI*u)**2) * low;
      const taper = Math.min(1,t*400,(length-1-i)/850);
      if(kind==="sword") return taper*(.68*(noise-low)*Math.exp(-180*(u-.24)**2)+
        (t>.16?.19*Math.sin(t*17400)*Math.exp(-10*(t-.16)):0));
      if(kind==="whoosh") return taper*(low+.11*Math.sin(400*t+660*t*t))*Math.sin(Math.PI*u)**2;
      if(kind==="boom") return taper*(.69*Math.sin(phase)*Math.exp(-2.5*t)+.32*low*Math.exp(-5*t));
      if(kind==="thunder") {
        rumble+=.023*(noise-rumble);
        const burst=Math.exp(-16*t)+.6*Math.exp(-95*(t-.29)**2)+.45*Math.exp(-35*(t-1.05)**2);
        return taper*(1-u)*Math.tanh(2.8*rumble*(.5+burst)+.36*low*burst);
      }
      return (rise || kind === "sweep" ? air : transient)*Math.min(1,t*700,(length-1-i)/500);
    });
    return {sampleRate:SR, length, channels:[mono]};
  }
  // Repeat a brief slice of the actual ending with a smooth overlap and release.
  function hold(channels, seconds) {
    const length = Math.round(seconds*SR), n = channels[0].length, step = Math.floor(n/2);
    const out = channels.map((data) => Float32Array.from({length}, (_,i) => {
      const j = i % step, f = .5-.5*Math.cos(Math.PI*j/step);
      return (data[j+step]*(1-f) + data[j]*f) * Math.min(1,i/240) * (1-i/length)**2;
    }));
    return {sampleRate:SR,length,channels:out};
  }
  return { pulse, tempoMatch, countAt, suggestions, matchSpeed, stepEdge, editEdge, solo, practice, effect, hold };
});
