"use strict";
const assert = require("node:assert/strict");
const M = require("../app/mix.js"), F = require("../app/forms.js");
const m = M.create();
const p = M.put(m,{track:1,a:0,b:40,at:0,rec:"a"});
const c = M.put(m,{track:1,a:4,b:24,at:40,rec:"b"});
const z = M.put(m,{track:2,a:0,b:1,at:30,rec:"fx"});
const unchanged = JSON.stringify(m);
const seq = M.sequence(m,1,true,new Set([p.id,c.id]));
assert.equal(seq.clips.length,2);
assert.equal(M.get(seq.mix,z.id).track,2);
assert.equal(M.get(seq.mix,z.id).at,30);
assert.equal(JSON.stringify(m),unchanged);
assert.equal(M.job(m).total,60*M.SR);
assert.equal(M.job({...m,endingFade:2}).fo,2*M.SR);
console.log("PASS  selected tracks preserve unrelated layers and timing");

{
  const d = M.sequence(m,1);
  d.clips[0].fx = {speed:1.25, gain:3, fo:.1};
  d.clips[1].fx = {speed:.5, gain:-2, fi:.2};
  d.gaps[0] = -1;
  M.arrange(d);
  const original = JSON.stringify(d);
  assert.equal(F.stepEdge(d.clips[0],0,-1,"0.1"),39.875);
  assert.equal(F.stepEdge(d.clips[1],1,1,"0.1"),4.05);
  const marks = [3.5,4,4.5,7];
  assert.equal(F.stepEdge(d.clips[1],1,-1,"beat",marks),3.5);
  assert.equal(F.stepEdge(d.clips[1],1,1,"beat",marks),4.5);
  assert.equal(F.stepEdge(d.clips[1],1,1,"beat",[7]),null);
  assert.equal(F.stepEdge(d.clips[0],0,-1,"beat",null),null);
  const range = {a:2,b:42};
  const one = F.editEdge(d,0,0,35,range);
  const two = F.editEdge(one,0,1,5,range);
  assert.equal(two.clips[1].at,27);
  assert.equal(M.get(two.mix,z.id).at,30);
  assert.equal(two.clips[1].fx.fi,.2);
  assert.equal(two.clips[0].fx.fo,.1);
  assert.throws(()=>F.editEdge(d,0,0,47,range),/within/);
  assert.throws(()=>F.editEdge(d,0,1,23.99,range),/at least/);
  assert.throws(()=>F.editEdge(d,0,1,23.5,range),/crossfade/);
  const a = F.solo(two.mix,two.clips[0],0), b = F.solo(two.mix,two.clips[1],1);
  assert.deepEqual([a.at,a.to,b.at,b.to],[23,28,0,5]);
  assert.equal(M.job(a.mix).parts.length,1);
  assert.equal(M.job(a.mix).parts[0].gain,3);
  assert.equal(M.job(b.mix).parts[0].gain,-2);
  assert.equal(F.solo(two.mix,{...two.clips[1],b:6},1).to,2);
  M.addCue(two.mix,"Landing",42,"lock");
  assert.throws(()=>F.editEdge(two,0,0,33,range),/Landing/);
  assert.equal(JSON.stringify(d),original);
  console.log("PASS  both edges, speed-aware nudges, beat gaps, locks, fades and isolated five-second previews");
}

const kick = M.addCue(m,"Kick",32,"lock"), finish = M.addCue(m,"Finish",58,"lock");
const fixed = M.addCue(m,"Absolute",15,"time"), movable = M.addCue(m,"Count",43,"music",null,true);
assert.equal(M.conflict(m),"");
const snap = JSON.stringify(m);
for (const op of [
  a => {M.get(a,p.id).b = 30;},
  a => {M.get(a,c.id).at--;},
  a => {M.get(a,p.id).fx = {speed:1.2};},
  a => M.remove(a,[p.id],true),
  a => M.cutStretch(a,1,45,61,false),
  a => M.setJoin(a,M.get(a,p.id),M.get(a,c.id),38,5)
]) {
  const test = JSON.parse(snap);
  op(test);
  assert.match(M.conflict(test),/Unlock/);
}
const split = M.split(m,p.id,10);
assert.equal(kick.clip,split.id);
assert.equal(M.conflict(m),"");
assert.equal(M.cueTime(m,finish),58);
assert.equal(M.cueTime(m,fixed),15);
finish.locked = false;
c.at++; M.syncCues(m);
assert.equal(movable.at,44);
assert.equal(finish.at,59);
assert.equal(M.cueTime(m,fixed),15);
console.log("PASS  locks cover split, trim, move, tempo, join and delete");

const beats = Float64Array.from({length:120},(_,i) => i/2);
assert.equal(F.countAt(m,c,beats,14),1);
assert.equal(F.countAt(m,c,beats,21),8);
assert.equal(F.countAt(m,c,beats,22),1);
assert.equal(F.pulse(beats,5),120);
assert.equal(F.pulse([],3),0);
assert.equal(F.pulse([0,.2,.9,1,1.4,2,2.8,3.1,3.7,4,4.8],3),0);
assert.equal(F.tempoMatch(120,60),null);
assert.equal(F.tempoMatch(120,64).scale,2);
assert.equal(F.tempoMatch(120,90),null);
const base = JSON.parse(snap), draft = M.sequence(base,1);
assert.equal(F.matchSpeed(draft,0,1.1),null);
draft.mix.cues = [];
const matched = F.matchSpeed(draft,0,1.1);
assert.ok(Math.abs(M.lengthOf(matched.mix) - (40+20/1.1)) < 1e-6);
assert.equal(draft.clips[1].fx,undefined);
for (const rate of [.5,.75,1,1.1]) {
  const copy = F.practice(base,rate);
  assert.ok(Math.abs(M.job(copy).total/M.SR - 60/rate) < 2/M.SR);
  assert.equal(M.get(copy,z.id).at,30/rate);
}
assert.equal(JSON.stringify(base),snap);
console.log("PASS  pulse confidence, half-time, counts, practice isolation and speed locks");
for (const kind of ["impact","drum","rise","sweep"]) {
  const data = F.effect(kind);
  assert.ok(data.length && data.channels[0].every(v=>isFinite(v) && Math.abs(v)<=1));
  const tail = F.hold(data.channels,1);
  assert.equal(tail.length,48000);
  assert.ok(tail.channels[0].every(Number.isFinite));
}
console.log("PASS  local effects and tail lengths");
