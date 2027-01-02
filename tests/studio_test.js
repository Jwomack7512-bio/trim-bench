"use strict";
const assert=require("node:assert/strict"), M=require("../app/mix.js"), F=require("../app/forms.js"),
  D=require("../app/dsp.js"), T=require("../app/studio.js");
const m=M.create();
const put=(at,a,b,track=1)=>M.put(m,{rec:"song",track,a,b,at});
const one=put(0,0,5), two=put(6,5,10), three=put(11,10,15);
const start=JSON.stringify(m);
const options=(target,mix=m,rows)=>T.fit(mix,target,rows).options;
assert.equal(options(16).length,0);
assert.equal(options(15)[0].mix.clips[1].at,5);
assert.ok(options(14).some(x=>x.label.includes("crossfade")));
assert.ok(options(15).some(x=>x.label.includes("tempo")));
assert.equal(options(17)[0].hold,1);
for(const v of options(15.5)) assert.ok(Math.abs(v.end-15.5)<.001 && !M.conflict(v.mix));
assert.equal(JSON.stringify(m),start);
const locked=structuredClone(m);
M.addCue(locked,"Final",15,"lock");
assert.equal(options(15,locked).length,0);
assert.match(T.fit(locked,15).reasons.join(""),/Final/);
assert.equal(options(16.8,locked)[0].hold,.8000000000000007);
const repeat=structuredClone(m);
repeat.clips[1].at=5;repeat.clips[2].at=10;
repeat.clips[1].a=0;repeat.clips[1].b=5;
assert.ok(options(10,repeat).some(p=>p.mix.clips.length===2 && p.label.includes("repeat")));
const layered=structuredClone(m);
M.put(layered,{rec:"song",track:2,at:10,a:0,b:2});
assert.equal(options(15,layered)[0].mix.clips.at(-1).at,9);
console.log("PASS  exact fits, locked finish, repeats, gaps, holds and multiple tracks");
const env=new Float32Array(1500);env.fill(.03,500,1000);
const recs=new Map([["song",{prep:{env,envHop:.01}}]]);
const y=T.energy(M.job(m),recs,160);
assert.equal(y[30],0); assert.ok(y[80]>.98);assert.equal(y[148],0);
const alt=structuredClone(m);
alt.clips[1].fx={speed:2};alt.clips[1].track=2;alt.tracks[1].mute=true;
assert.ok(T.energy(M.job(alt),recs,160).every(v=>v===0));
alt.tracks[1].mute=false;
const z=T.energy(M.job(alt),recs,160);
assert.ok(z[80]>.9 && !z[90]);
M.silenceStretch(alt, {track:2,t0:7,t1:8.4});
assert.equal(T.energy(M.job(alt),recs,160)[80],0);
assert.ok(T.sections(T.smooth(new Float32Array(7200)),3600).every(r=>r.label==="Quiet"));
const levels=Float32Array.from({length:160},(_,i)=>i<40?.25:i<80?.97:i<120?.25:.97);
const rows=T.sections(levels,40,[.1,10.1,20.1,30.1]);
assert.ok(rows.some(r=>r.label==="Drop"&&r.a===10.1));
const pattern=Float32Array.from({length:128},(_,i)=>.7+.09*Math.sin(Math.PI*i/16));
assert.ok(T.sections(pattern,32).some(p=>p.repeated));
const major=T.key([6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88]);
assert.equal(major.label,"C major");
assert.ok(T.compatible(major,{root:9,minor:1}));
assert.ok(!T.compatible(major,{root:3,minor:0}));
assert.equal(T.key(Array(12).fill(0)),null);
for(const name of Object.keys(T.templates)) {
  const draft=structuredClone(m);
  T.addTemplate(draft,name,16);
  assert.ok(draft.cues.length>=5 && draft.cues.every(q=>q.at<16 && !q.locked));
}
console.log("PASS  energy, silence, key confidence, beat boundaries and all templates");
const scan=T.inspector(1000);
scan.push([new Float32Array(500),Float32Array.of(1,...new Float32Array(499))]);
scan.push([Float32Array.of(0,.1),Float32Array.of(0,.1)]);
const result=scan.finish();
assert.equal(result.peak,1);assert.equal(result.issues.length,4);
for(const kind of ["sword","boom","thunder","whoosh"]){
  const data=F.effect(kind),x=data.channels[0];
  assert.ok(x.length && x.every(v=>Math.abs(v)<=1) && x.some(v=>v>.05) && x.at(-1)===0);
}
console.log("PASS  stereo inspection with silence across blocks, transients and local effects");
async function masks(){
  const sr=M.SR, len=sr*3;
  const tone=Float32Array.from({length:len},(_,i)=>.24*Math.sin(2*Math.PI*i*90/sr)+.15*Math.sin(2*Math.PI*i*980/sr)+
    (i%(sr/2)<400?.25*Math.sin(i*i*.19):0));
  const input=M.create();
  M.put(input,{track:1,at:0,a:0,b:3,rec:"tone"});
  for(const focus of ["bass","drums"]){
    const t=performance.now(),mem=process.memoryUsage().rss, jb=M.job(input), chunks=[];
    jb.parts[0].chain={focus};
    for await(const block of M.render(jb,D.pageHost(),{read:(p,o,n)=>[tone.slice(o,o+n),tone.slice(o,o+n)]}))chunks.push(block[0]);
    assert.equal(chunks.reduce((s,c)=>s+c.length,0),len);
    let low=0,high=0,j=0,peak=0;
    for(const ch of chunks)for(const x of ch){
      low+=x*Math.sin(2*Math.PI*j*90/sr);
      high+=x*Math.sin(2*Math.PI*j*980/sr);
      peak=Math.max(peak,Math.abs(x));j++;
    }
    if(focus==="bass")assert.ok(Math.abs(low)>Math.abs(high)*10);
    if(focus==="drums")assert.ok(Math.abs(low/len)<.03 && peak>.03);
    assert.ok(peak<=1 && !input.clips[0].fx);
    console.log("PASS ",focus,"3 seconds stereo",Math.round(performance.now()-t),"ms, process RSS change",Math.round((process.memoryUsage().rss-mem)/1048576),"MB");
  }
}
masks().catch(e=>{console.error(e);process.exitCode=1});
