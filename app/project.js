/* Editable .trimbench files. A small, versioned UTF-8 manifest followed by the
   original files in source order. No base64, external links or storage keys. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./mix.js"));
  else root.TBProject = factory(root.TBMix);
})(typeof self !== "undefined" ? self : globalThis, function (M) {
  "use strict";
  const MAGIC = "TRIMBENCH\n", HEADER = MAGIC.length + 4, LIMIT = 8 * 1024 * 1024;
  function check(ok, reason = "This project contains missing or invalid data.") {
    if (!ok) throw Error(reason);
  }
  const num = (v,lo=0,hi=86400) => Number.isFinite(v) && v >= lo && v <= hi;
  const text = v => typeof v === "string" && v.length <= 8192;
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  const list = (v,max=20000) => Array.isArray(v) && v.length <= max;
  const integer = v => Number.isSafeInteger(v) && v > 0;
  const options = (obj,names) => {
    for (const k of names) if (k in obj) check(typeof obj[k] === "boolean");
  };
  function effects(fx) {
    if (fx == null) return;
    const limits = {gain:[-144,144], bass:[-24,24], mid:[-24,24], high:[-24,24],
      drums:[-100,100], bline:[-100,100], pitch:[-24,24], nr:[0,100], hum:[0,60],
      sil:[0,60], speed:[.5,2], fi:[0,86400], fo:[0,86400]};
    check(object(fx));
    for (const [k,v] of Object.entries(fx)) check(Object.hasOwn(limits,k) && num(v,...limits[k]));
  }
  // Check the references and ranges before allocating any decoded audio.
  function validate({mix:m, tags, recs}) {
    check(object(m) && object(tags) && list(recs,1024) && recs.length);
    for (const k of ["album","artist","year"]) if (k in tags) check(text(tags[k]));
    const sources = new Map(), items = new Map(), tracks = new Set(), ids = new Set();
    let demos = 0;
    for (const r of recs) {
      check(object(r) && text(r.id) && r.id && !sources.has(r.id) && text(r.title) && text(r.name));
      check(num(r.dur) && r.dur>0 && (r.kind === "demo" ? r.size===0 && ++demos===1 : r.kind==="file" && integer(r.size)));
      sources.set(r.id,r.dur);
    }
    check(list(m.tracks,512) && m.tracks.length && list(m.bin) && m.bin.length && list(m.clips));
    check(integer(m.n) && m.n < 1e12 && num(m.soft));
    if(m.video!=null){
      const v=m.video;
      check(object(v) && text(v.name) && integer(v.size) && num(v.offset,-86400,86400) && [24,25,30,50,60].includes(v.fps));
    }
    options(m,["match","counts","warnTime"]);
    for (const k of ["target","endingFade"]) if (k in m) check(num(m[k]));
    function identify(v) {
      check(object(v) && integer(v.id) && v.id <= m.n && !ids.has(v.id));
      ids.add(v.id);
    }
    for (const t of m.tracks) {
      identify(t);
      check(text(t.name) && num(t.gain,-24,12));
      options(t,["mute","solo","effects","keep"]);
      tracks.add(t.id);
    }
    function range(p,rec) {
      check(object(p) && sources.has(rec) && num(p.a) && num(p.b) && p.a < p.b && p.b <= sources.get(rec)+.001);
    }
    for (const it of m.bin) {
      identify(it);
      range(it,it.rec);
      check(text(it.name) && Number.isSafeInteger(it.col) && it.col>=0);
      effects(it.fx);
      if (it.parts) {
        check(list(it.parts) && it.parts.length);
        for (const p of it.parts) range(p,it.rec);
      }
      items.set(it.id,it.rec);
    }
    for (const c of m.clips) {
      identify(c);
      range(c,c.rec); range(c.of,c.rec);
      check(items.get(c.item) === c.rec && tracks.has(c.track) && num(c.at));
      effects(c.fx);
      options(c,["effect"]);
      if ("silences" in c) {
        check(list(c.silences));
        let end = 0;
        for (const s of c.silences) {
          range(s,c.rec);
          check(s.a >= end);
          end = s.b;
        }
      }
      if (c.line) {
        check(list(c.line));
        let t = 0;
        for (const p of c.line) {
          check(object(p) && num(p.v,0,1) && num(p.t,t));
          t = p.t;
        }
      }
    }
    check(!("cues" in m) || list(m.cues));
    for (const q of m.cues || []) {
      identify(q);
      check(text(q.label) && num(q.at));
      options(q,["count","locked"]);
      if (q.clip != null) check(integer(q.clip) && num(q.point) && M.cueTime(m,q) != null);
      else check(!q.locked);
    }
    check(!M.conflict(m));
  }

  async function pack(record, audio, video = null) {
    const files = [], recs = [];
    for (const r of record.recs) {
      const file = r.kind === "demo" ? null : await audio(r);
      if (r.kind !== "demo" && !file?.size) throw Error("Restore the audio for “" + r.title + "” first.");
      if (file) files.push(file);
      recs.push({ id:r.id, title:r.title, name:r.name || "", dur:r.dur,
        kind:file ? "file" : "demo", size:file?.size || 0 });
    }
    const mix=structuredClone(record.state.mix);
    if(mix.video) delete mix.video.ref;
    const data = {version:video ? 2 : 1, mix, tags:record.tags, recs};
    if(video){
      check(video.size && video.size===mix.video?.size,"Relink the video before including it.");
      data.videoBytes=video.size;
      files.push(video);
    }
    validate(data);
    const json = new TextEncoder().encode(JSON.stringify(data));
    check(json.length <= LIMIT,"Project metadata exceeds 8 MB.");
    const length = new DataView(new ArrayBuffer(4));
    length.setUint32(0,json.length,true);
    return new Blob([MAGIC,length,json,...files],{type:"application/octet-stream"});
  }

  async function unpack(file) {
    const header = await file.slice(0,HEADER).arrayBuffer();
    check(header.byteLength === HEADER && new TextDecoder().decode(header.slice(0,MAGIC.length)) === MAGIC,
      "Select a .trimbench project file.");
    const length = new DataView(header).getUint32(MAGIC.length,true);
    let offset = HEADER+length;
    check(length && length<=LIMIT && offset<=file.size,"The project header is incomplete or damaged.");
    let data;
    try {
      const json = await file.slice(HEADER,offset).text();
      data = JSON.parse(json,(k,v) => ["__proto__","constructor","prototype"].includes(k) ? undefined : v);
    } catch { throw Error("The project header is damaged."); }
    check(data?.version === 1 || data?.version === 2,"This project needs a different version of Trim Bench.");
    validate(data);
    const recs = data.recs.map(({id,kind,title,name,dur,size}) => {
      check(size <= file.size-offset,"The project is missing some audio.");
      const blob = size ? file.slice(offset,offset+size) : null;
      offset += size;
      return {id,kind,title,name,dur,fileSize:size,blob,aid:null,size:0};
    });
    let video=null;
    if(data.mix.video) delete data.mix.video.ref;
    if(data.version===2) {
      check(data.videoBytes===data.mix.video?.size && file.size-offset===data.videoBytes,"The included video is incomplete.");
      video=file.slice(offset);
    } else check(offset===file.size,"Unexpected data after the last recording.");
    const {artist="",album="",year=""} = data.tags;
    return {mix:data.mix,tags:{artist,album,year},recs,video};
  }
  return {pack,unpack};
});
