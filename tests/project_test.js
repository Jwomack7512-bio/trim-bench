"use strict";
const assert = require("node:assert/strict");
const M = require("../app/mix.js"), P = require("../app/project.js");
async function test() {
  const m = M.create();
  const rec = {id:"r",aid:"secret-history-id",title:"Song",kind:"file",name:"Song.wav",url:"private-link",dur:12};
  const fx = {gain:2.5,speed:1.25,fo:1,drums:2};
  const item = {rec:rec.id,id:++m.n,a:0,b:12,parts:[{a:0,b:4},{a:6,b:12}],name:"Intro",col:0,fx};
  m.bin = [item];
  const c = M.put(m,{rec:rec.id,track:1,at:2,a:.1,b:4,item:item.id,fx});
  M.addCue(m,"First kick",3,"lock");
  M.rideStretch(c,1,2,-3);
  M.silenceStretch(m,{track:1,t0:2.5,t1:3.5});
  const record = {state:{mix:m},tags:{album:"Test",artist:"Karate",year:"2026"},recs:[rec]};
  const file = new Blob(["audio source"]);
  const encoded = await P.pack(record,()=>file);
  const result = await P.unpack(encoded);
  assert.deepEqual(result.mix,m);
  assert.deepEqual(result.tags,record.tags);
  assert.equal(await result.recs[0].blob.text(),await file.text());
  assert.equal(result.recs[0].aid,null);
  assert.ok(!(await encoded.text()).includes("secret-history-id"));
  assert.ok(!(await encoded.text()).includes("private-link"));
  assert.equal(M.conflict(result.mix),"");
  console.log("PASS  project round trip retains effects, silence, automation, multipart sources and cue locks");
  await assert.rejects(P.pack(record,()=>null),/Restore/);
  await assert.rejects(P.unpack(new Blob(["ordinary audio file"])),/Select/);
  await assert.rejects(P.unpack(encoded.slice(0,-1)),/missing some audio/);
  await assert.rejects(P.unpack(new Blob([encoded,"extra"])),/Unexpected/);
  const header = new DataView(await encoded.slice(0,14).arrayBuffer());
  const n = header.getUint32(10,true);
  const manifest = JSON.parse(await encoded.slice(14,14+n).text());
  function change(fn) {
    const data = structuredClone(manifest);
    fn(data);
    const json = new TextEncoder().encode(JSON.stringify(data));
    header.setUint32(10,json.length,true);
    return new Blob([header,json,file]);
  }
  await assert.rejects(P.unpack(change(data=>data.version=999)),/version/);
  await assert.rejects(P.unpack(change(data=>data.version=2)),/video/);
  const video=new Blob(["test video"]);
  m.video={name:"Form.webm",size:video.size,offset:-1.25,fps:30,ref:"private-ref"};
  const without=await P.pack(record,()=>file);
  const withMedia=await P.pack(record,()=>file,video);
  assert.equal((await P.unpack(without)).video,null);
  assert.ok(!(await without.text()).includes("test video"));
  assert.ok(!(await withMedia.text()).includes("private-ref"));
  const decoded=await P.unpack(withMedia);
  assert.equal(await decoded.video.text(),"test video");
  assert.equal(decoded.mix.video.offset,-1.25);
  await assert.rejects(P.unpack(withMedia.slice(0,-1)),/video/);
  console.log("PASS  video export is opt-in and retains alignment without local storage keys");
  for(const edit of [
    data=>data.mix.clips[0].fx.speed=0,
    data=>data.mix.tracks[0].id=data.mix.tracks[1].id,
    data=>data.mix.clips[0].item=777,
    data=>data.mix.clips[0].track=999,
    data=>data.mix.clips[0].b=30,
    data=>data.mix.clips[0].at=-1,
    data=>data.mix.bin[0].rec="missing",
    data=>data.mix.bin[0].parts[0].a=45,
    data=>data.mix.cues[0].at+=1,
    data=>data.mix.clips[0].line[1].v=33,
    data=>data.mix.clips[0].silences=[{a:1,b:2},{a:1.5,b:3}],
    data=>data.mix.clips[0].silences=[{a:1,b:30}],
    data=>data.recs[0].kind="youtube",
    data=>data.recs[0].size=-1,
  ]) await assert.rejects(P.unpack(change(edit)),/invalid/);
  console.log("PASS  refuses incomplete, unsupported and invalid projects");
}
test().catch(e=>{console.error(e);process.exitCode=1});
