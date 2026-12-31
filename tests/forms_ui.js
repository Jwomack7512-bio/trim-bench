// node tests/offline_check.js --forms. Five local test tones, no user files or audio output.
"use strict";
const assert = require("node:assert/strict");
module.exports = async (call,evaluate) => {
  async function run(s) {
    const v = await evaluate(s);
    if (v.exceptionDetails) throw Error(v.exceptionDetails.exception.description);
    return v.result.value;
  }
  async function check(s,label) {
    assert.ok(await run(s),label + " — " + await run("JSON.stringify([errors,el('formMsg').textContent,el('rtError').textContent,el('statusMsg').textContent])"));
    console.log("PASS ",label);
  }
  async function wait(s) {
    for (let k=0;k<150;k++) {
      if (await run(s)) return;
      await new Promise((resolve) => setTimeout(resolve,150));
    }
    throw Error(s + " timed out " + await run("JSON.stringify([window.errors,document.body.innerText.slice(-380)])"));
  }
  await wait("document.readyState === 'complete' && !!window.TBFormView");
  await call("Emulation.setDeviceMetricsOverride",{width:760,height:620,deviceScaleFactor:1,mobile:false});
  await run(`
    window.errors=[];
    window.addEventListener("error", e=>errors.push(e.message));
    window.addEventListener("unhandledrejection", e=>errors.push(String(e.reason)));
    window.el=id=>document.getElementById(id);
    window.q=s=>document.querySelector(s);
    window.click=id=>el(id).click();
    window.val=(id,v)=>{el(id).value=v;for(const k of ["input","change"])el(id).dispatchEvent(new Event(k,{bubbles:true}))};
    window.tab=id=>q("[data-form="+id+"]").click();
    window.saved=async()=> (await TBHistory.list())[0]?.state.mix;
    window.key=k=>document.dispatchEvent(new KeyboardEvent("keydown",{key:k,bubbles:true}));
    window.audioLengths=[];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){if(this.loop) audioLengths.push(this.buffer.duration);return start.apply(this,args)};
    window.confirm=()=>false;
    HTMLAnchorElement.prototype.click=async function(){
      const b=await (await fetch(this.href)).blob();
      if (this.download.endsWith(".trimbench")) { window.projectFile = new File([b],this.download); return; }
      const a=await new OfflineAudioContext(2,1,48000).decodeAudioData(await b.arrayBuffer());
      window.exportSecs=a.duration;
      window.rendered = a.getChannelData(0).slice();
    };
    click("modeMix");
    const input=el("mixInput"), files=new DataTransfer();
    for(let k=1;k<=5;k++){
      const tone=Float32Array.from({length:480000},(_,i)=>.12*Math.sin(2*Math.PI*(140+30*k)*i/48000));
      files.items.add(new File([TBEncode.wav({channels:[tone],sampleRate:48000,length:tone.length})],"Song "+k+".wav"));
    }
    input.click=()=>{input.files=files.files;input.dispatchEvent(new Event("change"))};
    click("mixLibraryFiles");delete input.click;
  `);
  await wait('el("binBody").rows.length===5 && !el("mixArrange").disabled');
  await check('el("btnPlay").disabled && el("btnExport").disabled',"library import leaves timeline empty");
  await run('q("[data-act=append]").click();click("rtPlay")');
  await wait('el("rtTime").textContent.includes(":")');
  await run('click("rtPlay");val("rtOut",5);click("rtCopy");for(let i=1;i<5;i++){el("rtSource").selectedIndex=i;click("rtAdd")}');
  await check('el("rtLength").textContent.includes("0:50.00") && document.querySelectorAll(".rt-row").length===6',"five sources with a repeated excerpt");
  await run('click("rtRemove");el("rtSource").selectedIndex=4;click("rtAdd");q(".rt-link").click();click("rtPause");click("rtCloseGaps");click("rtSmart")');
  await wait('!el("rtSmart").disabled');
  await check('!el("rtSuggestion").hidden && el("rtSmartNote").textContent.includes("uncertain")',"Smart Merge handles sources without a pulse");
  await run('val("rtSuggestion","0");click("rtApply");click("btnZoomFit")');
  await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  const [x,y] = await run(`(() => {const r=el("wave").getBoundingClientRect();
    return [r.left+r.width*5/51.5,r.top+q("#trackList .thead").offsetHeight-16]})()`);
  for(const type of ["mousePressed","mouseReleased"]) await call("Input.dispatchMouseEvent",{type,x,y,button:"left",buttons:type==="mousePressed"?1:0,clickCount:1});
  await check('el("dlgRoutine").open && !el("rtJoin").hidden',"timeline shortcut goes straight to the join");
  await run(`
    window.side=(k,s)=>el("rtPair").children[k].querySelector(s);
    window.sideVal=(k,s,v)=>{const a=side(k,s);a.value=v;for(const event of ["input","change"])a.dispatchEvent(new Event(event))};
    click("rtLoop");side(0,".rt-solo").click();
  `);
  await wait('audioLengths.length>0 && el("rtTime").textContent.includes(":")');
  await check('audioLengths.at(-1)===5 && side(0,".rt-solo").ariaPressed==="true"',"solo the last five seconds of A");
  await run('side(1,".rt-solo").click()');
  await wait('audioLengths.length>=2 && el("rtTime").textContent.includes(":")');
  await check('audioLengths.at(-1)===5 && side(1,".rt-solo").ariaPressed==="true"',"switch directly to first five seconds of B");
  await run('click("rtPlay");side(0,".rt-edge button").click();side(1,".rt-edge button:last-child").click();sideVal(0,"input[type=range]",-4);sideVal(1,"input[type=range]",2)');
  await wait('el("rtTime").textContent.includes(":") && audioLengths.length>=3');
  await check('el("rtLength").textContent.includes("0:49.80") && side(0,"output").textContent==="-4 dB" && side(1,"output").textContent==="+2 dB" && !el("rtPair").hidden',"nudge both edges and set independent levels during loop");
  await run('click("rtPlay");sideVal(1,"input[type=text]","11");click("rtMixView")');
  await check('el("rtError").textContent.includes("within") && el("rtPair").hidden && el("rtWave").clientWidth>0',"reject an invalid entry and switch to overlap");
  await run('click("rtPairView");click("rtBlend");click("rtCut");click("rtFixed")');
  await check('side(0,"input").disabled && side(1,"input").value==="0:00.100" && el("rtAnchor").textContent==="0:04.90"',"fixed timing keeps the edited cuts after switching styles");
  await run('click("rtApply");audioLengths.length=0');
  await wait('saved().then(m=>m?.clips.some(c=>c.fx?.gain===-4) && m.clips.some(c=>c.fx?.gain===2))');
  await run('click("btnUndo");click("mixArrange");q(".rt-link").click()');
  await check('el("rtLength").textContent.includes("0:50.00") && side(0,"output").textContent==="0 dB"',"both songs and levels undo as one edit");
  const [edgeX,edgeY] = await run('(()=>{const r=side(0,"canvas").getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()');
  for (const type of ["mousePressed","mouseMoved","mouseReleased"])
    await call("Input.dispatchMouseEvent",{type,x:type==="mousePressed" ? edgeX-35 : edgeX,y:edgeY,button:"left",buttons:type==="mouseReleased"?0:1,clickCount:1});
  await check('Math.abs(Number(side(0,"input").value.split(":")[1])-4)<.05 && side(1,"input").value==="0:00.000"',"drag the outgoing cut without changing the other recording");
  await run('click("rtBlend");val("rtSeconds","5")');
  await check('el("rtApply").disabled',"overlong requested crossfade cannot be applied");
  await run('sideVal(0,"input[type=text]","4.5")');
  await check('!el("rtApply").disabled && el("rtSeconds").value==="1" && el("rtLength").textContent.includes("0:48.50")',"manual edit restores the actual overlap after a rejected length");
  await run('click("rtCancel");click("mixForm");val("formTarget","0:45");click("formCounts");click("formSet")');
  await check('el("mixClock").textContent.includes("5.00 over") && el("dlgForm").scrollWidth<=el("dlgForm").clientWidth',"audible routine clock and compact form layout");
  await run('val("cueMode","lock");val("cueName","Kick");val("cueAt","32");click("cueCount");click("cueAdd");val("cueName","Finish");val("cueAt","48");click("cueAdd")');
  await check('q("#cueList .locked") && el("cueList").children.length===2',"two persistent choreography locks");
  await run('click("formDone");click("mixArrange");q(".rt-link").click();side(0,".rt-edge button").click()');
  await check('el("rtError").textContent.includes("Kick") && side(0,"input").value==="0:05.000" && !el("rtApply").disabled',"nudge cannot disturb a later lock or invalidate the last good edit");
  await run('click("rtBlend")');
  await check('el("rtApply").disabled && el("rtError").textContent.includes("Kick")',"locked hit blocks transition ripple");
  await run('click("rtCancel");click("btnShowExport");val("optFormat","wav");click("btnExport")');
  await check('el("dlgExport").open && !el("formWarning").hidden',"target warning lets you cancel export");
  await run('click("closeExport");click("mixForm");tab("formPractice");val("prStart","32");val("prEnd","48");val("prSpeed",".75");click("prPlay")');
  await wait('el("prTime").textContent.startsWith("0:32.")');
  await run('click("prPlay");val("prStart","0");val("prEnd","32");val("prSpeed",".5");click("prPlay")');
  await check('el("btnLoop").ariaPressed==="true"',"slow practice between cues");
  await run('click("prPlay");val("prStart","48");val("prEnd","50");val("prClicks","4");click("prPlay")');
  await check('el("prTime").textContent.includes("Counting in")',"optional count-in before practice");
  await wait('audioLengths.length>0');
  await check('audioLengths.at(-1)===4',"two-second finish plays for four seconds at half speed");
  await run('click("prPlay");tab("formFinish");val("fxAt","32");click("fxTry")');
  await wait('el("formMsg").textContent.includes("peak")');
  await run('click("fxAdd")');
  await wait('el("formMsg").textContent.includes("added at")');
  await run('val("endKind","fade");val("endLength","1");click("endApply");click("endTry")');
  await wait('el("lcdTime").textContent.startsWith("0:43.")');
  await run('click("endTry");val("endKind","hold");click("endApply")');
  await wait('el("formMsg").textContent.includes("Held tail added")');
  await check('el("formClock").textContent.includes("0:51.00")',"held tail is rendered from the actual last section");
  await run('click("formUndo");val("endKind","hit");click("endApply")');
  await wait('el("formMsg").textContent.includes("Impact added")');
  await check('el("formClock").textContent.includes("0:50.85")',"final impact and undo");
  await run('click("formUndo");click("formScan")');
  await wait('el("formMsg").textContent.includes("Mix sample peak")');
  await check('el("formMsg").textContent.includes("dBFS") && !el("formMsg").classList.contains("warn")',"rendered stereo mix peak is below clipping");
  await run('click("formDone")');
  await wait('saved().then(m=>m?.cues?.length===2 && m.endingFade===1 && m.clips.length===7 && m.clips.some(c=>c.effect))');
  await check('saved().then(m=>m.cues[0].at===32 && m.cues[1].at===48 && m.target===45 && m.clips.every(c=>!c.fx?.speed))',"practice settings did not leak into project");
  await run('window.confirm=()=>true;click("btnShowExport");click("btnExport")');
  await wait('!!window.exportSecs');
  await check('exportSecs===50',"competition WAV uses normal speed and exact output duration");
  await run('window.firstRender=rendered;true');
  await run('click("mixNew")');
  await wait('!el("mixWelcome").hidden');
  await run('click("btnHistory")');
  await wait('q("#historyList .hacts button")');
  await run('q("#historyList .hacts button").click()');
  await wait('el("binBody").rows.length>=6 && el("busy").hidden');
  await run('click("mixForm");tab("formCues")');
  await check('el("cueList").children.length===2 && el("formClock").textContent.includes("0:50.00") && !q("[data-act=find]")',"History reopens the full routine with effects, sources and cues");
  await run('click("formDone");el("binBody").rows[3].querySelector(".c-len").click();key("Delete")');
  await check('el("statusMsg").textContent.includes("Unlock") && el("lcdTotal").textContent.includes("0:50")',"Delete cannot remove the clip under a lock");
  await run('val("sndSpeed",1.1)');
  await check('el("lcdTotal").textContent.includes("0:50") && el("sndSpeed").value==="1"',"tempo change cannot dislodge the locked kick");
  await run('click("btnHome");click("btnPlay");');
  await wait('el("lcdTime").textContent > "0:00.150"');
  await run('key("k")');
  await check('el("statusMsg").textContent.includes("Cue 3")',"quick cue from keyboard");
  await check('el("btnPlay").title.startsWith("Pause")',"marking does not interrupt playback");
  await run('click("btnStop");click("mixForm");tab("formCues");q("#cueList .locked").click()');
  await check('document.querySelectorAll("#cueList .locked").length===1',"explicit unlock");
  await run('click("formUndo");tab("formFinish");val("endKind","stop");click("endApply")');
  await check('el("formMsg").textContent.includes("Unlock")',"ending cannot cut off a locked hit");
  await run('click("formDone")');
  await run(`
    window.versions = async () => (await TBHistory.list()).filter(p=>p.snapshot);
    window.openFile = file => {
      const dt = new DataTransfer();dt.items.add(file);
      const input=el("projectInput");input.files=dt.files;input.dispatchEvent(new Event("change"));
    };
    click("btnHistory");click("snapshotNew");val("snapshotName","Dojo rehearsal");click("snapshotSave");
  `);
  await wait('!el("dlgSnapshot").open && q("#historyList .hinfo b")?.textContent.includes("Dojo rehearsal")');
  await check('versions().then(async ([v])=>v.recs.length===6 && v.recs.every(r=>r.aid) && v.state.mix.target===45 && (await TBHistory.list()).every(p=>p.recs.every((r,k)=>v.recs[k].aid===r.aid)))',"named snapshot shares its six audio sources");
  await run('q("#historyList .hacts button:nth-child(2)").click();val("snapshotName","Dojo final");click("snapshotSave")');
  await wait('q("#historyList .hinfo b")?.textContent.includes("Dojo final")');
  await run('click("projectSave")');
  await wait('!!window.projectFile');
  await check('projectFile.size>4800000 && !el("dlgHistory").open',"portable file downloads with the audio");
  await run('click("btnHistory")');
  await wait('q("#historyList .hacts button")?.textContent==="Open copy"');
  await run('q("#historyList .hacts button").click()');
  await wait('TBHistory.list().then(a=>a.length===3 && a[0].fromSnapshot==="Dojo final")');
  await run('click("mixForm");val("formTarget","1:05");click("formSet");click("formDone")');
  await wait('saved().then(m=>m.target===65)');
  await check('versions().then(([v])=>v.state.mix.target===45)',"editing a working copy leaves the named version untouched");
  await run(`(async()=>{
    for(let i=0;i<26;i++) await TBHistory.put({id:TBHistory.newId(),kind:"file",updated:Date.now()+i+1});
    await TBHistory.prune([],[]);
  })()`);
  await check('versions().then(async ([v])=>v.snapshot==="Dojo final" && (await TBHistory.list()).length===26 && !!await TBHistory.getAudio(v.recs[0].aid))',"snapshots and shared audio survive the 25-entry limit");
  await run('openFile(new File([projectFile.slice(0,-13)],"Truncated.trimbench"))');
  await wait('el("statusMsg").textContent.includes("missing some audio")');
  await check('el("mixClock").textContent.includes("15.00 left") && el("binBody").rows.length===6',"truncated project leaves the open mix intact");
  await run(`
    window.historyPut = TBHistory.put;
    TBHistory.put=async()=>{throw Error("Storage full")};
    window.confirm=()=>{window.prompted=true;return false};
    openFile(projectFile);
  `);
  await wait('!!window.prompted && el("busy").hidden');
  await check('el("mixClock").textContent.includes("15.00 left") && el("saveState").textContent==="Save failed"',"failed autosave allows cancelling a project switch");
  await run('TBHistory.put=historyPut;window.confirm=()=>true;true');
  await run('click("mixNew")');
  await wait('!el("mixWelcome").hidden');
  await run('TBHistory.clear()');
  await run('click("btnHistory");openFile(projectFile)');
  await wait('el("statusMsg").textContent.includes("as a new mix")');
  await check('TBHistory.list().then(a=>a.length===1 && a[0].state.mix.target===45 && a[0].state.mix.cues.filter(q=>q.locked).length===2 && a[0].recs.length===6 && !q("[data-act=find]"))',"clean History restores five songs, effect, target and locks");
  await run('window.exportSecs=0;click("btnShowExport");val("optFormat","wav");click("btnExport")');
  await wait('!!window.exportSecs');
  await check('exportSecs===50 && firstRender.every((v,i)=>Math.abs(v-rendered[i])<.0001)',"reopened portable project renders the same 50 seconds of audio");
  assert.deepEqual(await run("errors"),[]);
};
