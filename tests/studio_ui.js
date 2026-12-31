// Run with node tests/offline_check.js --studio. Uses a disposable browser
// profile, synthetic tones and a silent video of a moving test bar.
"use strict";
const assert=require("node:assert/strict");
module.exports=async (call,evaluate)=>{
  const run=async s=>{
    const r=await evaluate(s);
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception.description);
    return r.result.value;
  };
  const describe=()=>run('JSON.stringify([window.errors,el("formMsg").textContent,el("statusMsg").textContent,document.body.innerText.slice(-450)])');
  async function wait(s){
    for(let k=0;k<180;k++){
      if(await run(s))return;
      await new Promise(resolve=>setTimeout(resolve,110));
    }
    throw Error(s+" timed out "+await describe());
  }
  async function check(s,label){
    assert.ok(await run(s),label+" "+await describe()); console.log("PASS ",label);
  }
  await wait('document.readyState==="complete" && !!window.TBStudioView');
  await call("Emulation.setDeviceMetricsOverride",{width:760,height:560,deviceScaleFactor:1,mobile:false});
  await run(`
    window.errors=[];
    window.addEventListener("error",e=>errors.push(e.message));
    window.addEventListener("unhandledrejection",e=>errors.push(String(e.reason)));
    window.el=id=>document.getElementById(id);window.q=s=>document.querySelector(s);
    window.click=id=>el(id).click();
    window.tab=s=>q("[data-form=form"+s+"]").click();
    window.setV=(id,v)=>{const x=el(id);x.value=v;for(const k of ["input","change"])x.dispatchEvent(new Event(k,{bubbles:true}))};
    window.upload=(id,files)=>{const dt=new DataTransfer();for(const f of files)dt.items.add(f);const input=el(id);input.files=dt.files;input.dispatchEvent(new Event("change"))};
    window.saved=async()=> (await TBHistory.list())[0];
    window.downloads=[];
    HTMLAnchorElement.prototype.click=async function(){downloads.push(new File([await (await fetch(this.href)).blob()],this.download))};
    window.confirm=()=>true;
    window.files=[];
    for(let k=0;k<2;k++){
      const data=Float32Array.from({length:4*48000},(_,i)=> i>48000 && i<80000 ? 0 : .17*Math.sin(2*Math.PI*(100+k*200)*i/48000));
      files.push(new File([TBEncode.wav({channels:[data],sampleRate:48000,length:data.length})],"Test "+k+".wav"));
    }
    click("modeMix");setV("starterTemplate","Weapons");upload("mixInput",files);
  `);
  await wait('el("binBody").rows.length===2 && !el("mixArrange").disabled');
  await check('document.body.scrollWidth<=innerWidth && !el("flowExport").disabled',"compact workspaces");
  await run('click("flowCut");setV("rtSoloPiece","1")');
  await check('el("rtWave").clientWidth>600 && el("rtTitle").textContent==="Test 1" && !q(".rt-left").offsetWidth',"focused cut workspace with full-width waveform");
  await run('click("rtOrderView")');
  await check('q(".rt-left").offsetWidth && el("routineTitle").textContent==="Arrange routine"',"switch to running order without applying changes");
  await run('click("rtCancel")');
  await run('click("mixForm")');
  await check('el("cueList").children.length===5',"start from weapons template");
  await run('q(".cue-position").value="0:00.125";q(".cue-position").dispatchEvent(new Event("change"))');
  await check('q(".cue-position").value==="0:00.125"',"adjust template position precisely");
  await run('setV("cueTemplate","Creative");click("cueUse")');
  await check('el("cueList").children.length===10',"add template markers");
  await run('click("formUndo");click("formDone");click("flowLibrary");click("mapKeys")');
  await wait('el("formMsg").textContent.includes("Analyzed")');
  await check('el("mapGraph").width>0 && el("mapList").children.length && el("dlgForm").scrollWidth<=el("dlgForm").clientWidth',"routine energy overview with local key analysis");
  await run('setV("mapSource",el("mapSource").options[1].value);setV("mapFrom","0.2");setV("mapTo","1");setV("mapLabel","Flurry");click("mapPlay")');
  await wait('el("btnPlay").title.startsWith("Pause")');
  await run('click("mapKeep")');
  await check('el("binBody").rows[2].querySelector(".tx").value==="Flurry"',"save an auditioned excerpt in the library");
  await run('tab("Fit");setV("fitTarget","7.9");click("fitFind")');
  await check('el("fitChoices").children.length>=2 && el("fitChoices").innerText.includes("crossfade")',"find exact duration alternatives");
  await run('click("fitAfter")');
  await wait('el("btnPlay").title.startsWith("Pause")');
  await run('click("fitApply")');
  await check('el("formClock").textContent.includes("0:07.90 / 0:07.90")',"fit target clock");
  await run('click("formDone");click("btnShowExport");setV("optFormat","wav");click("btnExport")');
  await wait('downloads.length===1');
  await check('(async()=>{const a=await new OfflineAudioContext(2,1,48000).decodeAudioData(await downloads[0].arrayBuffer());return a.length===379200})()',"decoded WAV equals the competition target to one sample");
  await run('click("mixForm");click("formUndo");setV("fitTarget","8.5");click("fitFind");click("fitAfter")');
  await wait('el("fitAfter").dataset.playing==="true"');
  await run('new Promise(r=>setTimeout(r,500))');
  await check('!el("formMsg").classList.contains("warn")',"preview generated hold");
  await run('click("fitApply")');
  await wait('el("formClock").textContent.includes("0:08.50 / 0:08.50")');
  await run('click("formUndo");click("formDone");click("mixArrange");setV("rtFocus","drums");click("rtPlay")');
  await wait('el("rtTime").textContent.includes(":")');
  await run('setV("rtFocus","bass")');await wait('el("rtTime").textContent.includes(":")');
  await run('click("rtCancel");click("flowExport");click("stageCheck")');
  await wait('el("stageIssues").children.length>=2');
  await run('el("stageIssues").firstChild.lastChild.click()');
  await check('el("stageIssues").children.length>=1 && el("stageReport").textContent.includes("Peak")',"check and dismiss deliberate pauses");
  await run('upload("stageInput",[downloads[0]])');
  await wait('el("stageReport").textContent.includes("0:07.900")');
  await run('click("stageLoad")');
  await wait('!el("stageOpen").hidden');
  await run('click("stageOpen");click("stageGo")');
  await wait('!el("stageHold").hidden && el("stageTime").textContent>"0:00.1"');
  await run('click("stageHold");click("stageClose")');
  await check('el("dlgStage").open && !el("stageHold").hidden',"competition player rejects accidental tap and exit");
  await run('el("dlgStage").dispatchEvent(new KeyboardEvent("keydown",{key:"s"}))');
  await wait('el("stageState").textContent==="Stopped"');
  await run('click("stageClose");tab("Video")');
  await run(`(async()=>{
    const canvas=document.createElement("canvas");canvas.width=160;canvas.height=100;
    const g=canvas.getContext("2d"),stream=canvas.captureStream(30);
    const rec=new MediaRecorder(stream,{mimeType:"video/webm"}),data=[];
    rec.ondataavailable=e=>data.push(e.data);
    const done=new Promise(r=>rec.onstop=r);
    rec.start();
    for(let i=0;i<48;i++){
      g.fillStyle="black";g.fillRect(0,0,160,100);
      g.fillStyle="#49d3bc";g.fillRect(i*3,0,10,100);
      await new Promise(r=>setTimeout(r,38));
    }
    rec.stop();await done;stream.getTracks().forEach(s=>s.stop());
    window.videoFile=new File(data,"Dojo.webm",{type:"video/webm"});upload("videoInput",[videoFile]);
  })()`);
  await wait('!el("videoTools").hidden');
  await run('setV("videoSeek",.25);click("videoAlign");click("videoNext")');
  await check('Math.abs(el("videoPlayer").currentTime-.28333)<.003 && el("videoPlayer").muted',"align frame, step and keep camera muted");
  await run('setV("videoSeek",.6);setV("videoMove","Kick");click("videoMark");setV("videoTo","1.1");setV("videoSpeed",".75");click("videoLoop");click("videoPlay")');
  await wait('el("btnLoop").ariaPressed==="true" && !el("videoPlayer").paused');
  await run('new Promise(r=>setTimeout(r,1900))');
  await check('Math.abs(el("videoPlayer").currentTime-(+el("lcdTime").textContent.split(":")[1]+.25))<.22 && el("videoPlayer").playbackRate===.75',"slow video rehearsal stays aligned across loop");
  await run('click("videoPlay");click("formDone")');
  await wait('saved().then(p=>p.videoAid && p.state.mix.cues.some(q=>q.label==="Kick" && q.locked))');
  await run('click("btnHistory");click("projectSave")');
  await wait('downloads.length===2');
  await check('TBProject.unpack(downloads[1]).then(p=>p.video===null && p.mix.video.offset===.25)',"video excluded by default, offset retained");
  await run('click("btnHistory");click("projectVideo");click("projectSave")');
  await wait('downloads.length===3');
  await check('TBProject.unpack(downloads[2]).then(p=>p.video.size===videoFile.size)',"include rehearsal footage by explicit choice");
  await run('click("mixNew")');await wait('!el("mixWelcome").hidden');
  await run('click("btnHistory")');await wait('q("#historyList .hacts button")');
  await run('q("#historyList .hacts button").click()');await wait('el("busy").hidden && el("binBody").rows.length===3');
  await run('click("mixForm");tab("Video")');
  await wait('!el("videoTools").hidden');
  await check('el("videoOffset").value==="0.25" && el("videoCue").innerText.includes("Kick")',"reopen video, timing and named movement from local History");
  await run('click("formDone")');
  await run('click("btnHistory");upload("projectInput",[downloads[1]])');
  await wait('el("busy").hidden && el("statusMsg").textContent.includes("as a new mix")');
  await run('click("mixForm");tab("Video")');
  await check('el("videoTools").hidden && el("formMsg").textContent.includes("Relink")',"missing media offers relinking without changing the music");
  await run('upload("videoInput",[new File(["unplayable"],"bad.webm",{type:"video/webm"})])');
  await wait('el("formMsg").textContent.includes("supported")');
  await run('upload("videoInput",[videoFile])');await wait('!el("videoTools").hidden');
  await check('el("videoOffset").value==="0.25"',"unsupported media rejected and relink retains timing");
  await run('click("formDone");click("btnHistory");upload("projectInput",[downloads[2]])');
  await wait('el("busy").hidden && el("statusMsg").textContent.includes("as a new mix")');
  await run('click("mixForm");tab("Video")');await wait('!el("videoTools").hidden');
  await check('el("videoOffset").value==="0.25" && el("videoPlayer").videoWidth===160',"embedded portable video decodes in a new project");
  await run('tab("Stage");click("stageExport");setV("optFormat","mp3-320");click("btnExport")');
  await wait('downloads.length===4');
  await run('click("flowExport");upload("stageInput",[downloads[3]])');
  await wait('el("stageReport").textContent.includes("Peak")');
  await check('el("stageReport").textContent.includes(".mp3") && el("stageIssues").children.length>=2',"inspect actual compressed export");
  await run('click("formDone")');
  assert.deepEqual(await run("errors"),[]);
};
