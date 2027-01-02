// Run with node tests/offline_check.js --ui. Uses a disposable browser profile.
"use strict";
const assert = require("node:assert/strict");

module.exports = async (call, evaluate) => {
  async function run(expression) {
    const result = await evaluate(expression);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description);
    return result.result.value;
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(expression) {
    for (let i = 0; i < 180; i++) {
      if (await run(expression)) return;
      await wait(200);
    }
    throw Error("Timeout waiting for " + expression + " — " + await run("document.body.innerText.slice(-320)"));
  }
  async function check(expression, name) {
    assert.ok(await run(expression), name);
    console.log("PASS ", name);
  }
  async function size(width) {
    await call("Emulation.setDeviceMetricsOverride", { width, height: 680, deviceScaleFactor: 1, mobile: false });
    await wait(150);
  }
  await until('document.readyState === "complete" && !!document.getElementById("panels") && !!window.TBRoutine');
  await run(`
    window.errors = [];
    window.addEventListener("error", e => errors.push(e.message));
    window.addEventListener("unhandledrejection", e => errors.push(String(e.reason)));
    window.el = id => document.getElementById(id);
    window.click = id => el(id).click();
    window.q = selector => document.querySelector(selector);
    window.row = i => el("songBody").rows[i-1];
    window.key = key => document.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles:true}));
    window.setField = (x, v) => {
      x.value = v;
      for (const name of ["input","change"]) x.dispatchEvent(new Event(name, {bubbles:true}));
    };
    // Compare real samples from short loops without sending audio to the speakers.
    window.peaks = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      if (this.loop) peaks.push(this.buffer.getChannelData(0).reduce((peak, x) => Math.max(peak, Math.abs(x)), 0));
      return start.apply(this, args);
    };
    // Inspect the actual offline download in memory without writing a file.
    HTMLAnchorElement.prototype.click = async function() {
      const blob = await (await fetch(this.href)).blob();
      window.lastDownload = { name: this.download, size: blob.size };
      if (this.download.endsWith(".wav")) window.lastWave = blob;
      const bytes = new Uint8Array(await blob.slice(0,4096).arrayBuffer());
      const pos = new TextDecoder().decode(bytes).indexOf("TRCK");
      window.track = new TextDecoder("utf-16le").decode(bytes.slice(pos+13,pos+19));
    };
    true
  `);
  await size(1360);
  await check('!el("panels").offsetHeight && el("urlForm").hidden && el("wDemo").offsetWidth', "offline start");
  await run('click("wDemo")');
  await until('row(5) && el("busy").hidden && el("saveState").textContent === "Saved"');
  await run('row(1).querySelector(".c-n").click(); row(5).querySelector("input").click(); key("j"); key("m")');
  await check('el("btnMerge").disabled && el("btnJoin").disabled && row(5) && el("exportLabel").textContent === "Export 1 checked"', "single checkbox protects unrelated songs");
  await check('!el("dlgExport").open && !el("btnExport").offsetWidth && row(1).offsetWidth > 950', "song list uses the former export column");
  await run('click("btnShowExport")');
  await check('el("dlgExport").matches(":modal") && el("btnExport").offsetWidth && el("exportLabel").textContent === "Export 1 checked"', "toolbar opens export settings for checked songs");
  await run('click("closeExport")');
  await check('!el("dlgExport").open && !window.track && row(5).classList.contains("checked")', "closing settings preserves selection without exporting");
  await run('row(2).querySelector("input").click(); click("btnJoin")');
  await check('el("songBody").rows.length === 2', "join checked songs");
  await run('click("btnUndo"); click("chkAll"); click("btnMerge")');
  await check('el("songBody").rows.length === 4', "merge neighboring songs when none checked");
  await run('click("btnUndo"); click("modeTrim"); key("m"); key("j"); click("modeSplit")');
  await check('row(5)', "trim shortcuts leave songs intact");
  await run('row(1).querySelector("input").click(); row(5).querySelector("[data-act=export]").click()');
  await until('window.track');
  assert.equal(await run('track'), "5/5");
  console.log("PASS  exported MP3 track 5/5 with song 1 checked");
  await run('setField(row(1).querySelector(".st"),"0"); q(".find [data-ptab=sound]").click(); q("[data-snd=clean]").click(); click("btnTrimQuiet")');
  await check('row(1).querySelector(".st").value !== "0:00.000"', "trim leading silence");
  await run('click("btnUndo")');
  await check('row(1).querySelector(".st").value === "0:00.000"', "undo silence trim");
  await run('click("btnShowExport"); setField(el("optFade"),"1.5"); click("btnPresets"); setField(el("presetName"),"Test"); el("presetForm").requestSubmit(); setField(el("optFormat"),"wav"); setField(el("optFade"),"0")');
  await check('el("exportSummary").textContent.includes("WAV")', "live export summary");
  await run('click("btnPresets"); q("#presetList .hitem").click()');
  await check('el("optFormat").value === "mp3-192" && el("optFade").value === "1.5" && JSON.parse(localStorage.getItem("trimbench.prefs")).presets.length === 1', "preset saved and restored");
  await run('click("btnExport")');
  await check('!el("dlgExport").open && el("btnCancelExport").offsetWidth && el("btnShowExport").hidden', "export runs in the background with toolbar cancellation");
  await run('click("btnCancelExport")');
  await until('!el("btnShowExport").hidden && el("statusMsg").textContent === "Export cancelled"');
  await run('key("g"); setField(el("jumpTime"),"1:70"); el("timeForm").requestSubmit()');
  await check('el("dlgTime").open && !el("jumpTime").validity.valid', "bad timestamp rejected");
  await run('setField(el("jumpTime"),"1:02.345"); el("timeForm").requestSubmit()');
  await check('el("lcdTime").textContent === "1:02.345"', "jump to timestamp");
  await run('click("modeTrim"); setField(q("#secBody [data-edge=b]"),"1.5"); q("[data-snd=vol]").click(); setField(el("sndGain"), "-12"); key("l")');
  await until('el("lcdTime").textContent.startsWith("0:01.")');
  await wait(1450);
  await check('el("btnLoop").ariaPressed === "true" && el("lcdTime").textContent < "0:01.501"', "short section repeats");
  await run('key("b")');
  await until('peaks.length === 2');
  await check('peaks[0] > 0 && Math.abs(20 * Math.log10(peaks[1] / peaks[0]) - 12) < 0.15', "before bypasses the 12 dB cut");
  await check('el("btnBefore").ariaPressed === "true" && el("sndGain").value === "-12" && el("btnLoop").ariaPressed === "true"', "before preview keeps edits and loop");
  await run('click("modeSplit")');
  await check('el("btnLoop").ariaPressed === "false" && el("btnBefore").ariaPressed === "false"', "mode switch resets previews");
  await run('click("ptabMain")');
  // Also exercise the toolbar width when the helper's link box is present.
  await run('el("urlForm").hidden = false; el("offlineHelp").hidden = true');
  for (const w of [1360, 1151, 1080, 1041, 1008, 921, 901, 900, 801, 760]) {
    await size(w);
    await check('document.body.scrollWidth <= innerWidth && q(".toolbar .seg").scrollWidth <= q(".toolbar .seg").clientWidth && row(5).offsetWidth && row(5).getBoundingClientRect().right <= innerWidth', "song layout at " + w);
  }
  await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"e",ctrlKey:true,bubbles:true}))');
  await check('el("dlgExport").open && el("btnExport").offsetWidth && row(5).offsetWidth && el("dlgExport").scrollWidth <= el("dlgExport").clientWidth', "Ctrl+E opens compact export dialog over the current panel");
  await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until('!el("dlgExport").open');
  await run('click("modeTrim"); click("btnShowExport")');
  await check('el("tagAlbumLbl").textContent === "Title" && el("exportLabel").textContent === "Export trim" && q(".trimsel").offsetWidth === innerWidth', "trim settings and full-width sections");
  await run('setField(el("optFormat"),"wav"); click("btnExport")');
  await until('lastDownload.name.endsWith(".wav") && !el("btnShowExport").hidden');
  await check('lastDownload.size > 1000 && !el("dlgExport").open && el("btnCancelExport").hidden', "completed dialog export returns to editor");
  await run('click("modeMix"); click("mixDemo")');
  await until('el("binBody").rows.length === 3 && el("saveState").textContent === "Saved"');
  await run('click("btnShowExport")');
  await check('el("dlgExport").open && el("exportLabel").textContent === "Export mix" && el("tagAlbum").value === "Demo mix"', "mix settings");
  await run('click("closeExport")');
  await run('key("l");key("b")');
  await wait(900);
  await check('el("btnLoop").ariaPressed === "true" && el("btnBefore").ariaPressed === "true" && el("lcdTime").textContent !== "0:00.000"', "mix preview and loop");
  await run('click("btnStop"); q("[data-panel=sound]").click()');
  await check('el("soundPanel").offsetWidth && el("btnLoop").ariaPressed === "false"', "mix sound panel and stop");
  // Use real pointer capture on the compact timeline. The demo starts with a
  // piece at zero on track 1, so the playhead and its trim handle coincide.
  await run('click("btnHome"); click("btnZoomFit")');
  const [left, top, ruler, body] = await run(`(() => {
    const r = el("wave").getBoundingClientRect();
    return [r.left, r.top, r.height - 9, q("#trackList .thead").offsetHeight - 12];
  })()`);
  const mouse = (type, x, y, buttons, modifiers = 0) => call("Input.dispatchMouseEvent", {
    type, x: left + x, y: top + y, buttons, modifiers,
    button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1,
  });
  async function drag(x, to, y, modifiers) {
    await mouse("mouseMoved", x, y, 0, modifiers);
    await mouse("mousePressed", x, y, 1, modifiers);
    if (to !== x) await mouse("mouseMoved", to, y, 1, modifiers);
    await mouse("mouseReleased", to, y, 0, modifiers);
  }
  await drag(2, 80, body);
  const at80 = await run('el("lcdTime").textContent');
  await check('el("lcdTime").textContent !== "0:00.000" && el("binBody").rows[1].classList.contains("active")', "drag playhead off zero without changing the selected piece");
  await drag(80, 2, body);
  await check('el("lcdTime").textContent === "0:00.000"', "drag playhead back to exact start");
  await drag(40, 80, ruler);
  assert.equal(await run('el("lcdTime").textContent'), at80);
  await drag(3, 3, body);
  await check('el("lcdTime").textContent === "0:00.000" && el("binBody").rows[0].classList.contains("active")', "click waveform edge to seek without trimming");
  await run('click("btnPlay")');
  await until('el("lcdTime").textContent !== "0:00.000"');
  await drag(2, 80, body);
  await check('el("btnPlay").title.startsWith("Pause")', "resume playback after dragging the moving playhead");
  await until(`el("lcdTime").textContent > "${at80}"`);
  await run('click("btnStop"); click("btnHome")');
  await check('el("btnSilence").disabled && el("btnSilence").querySelector("span").offsetWidth', "Silence is visible and needs a highlight");
  await drag(110, 40, body);
  await check('el("statusMsg").textContent.startsWith("Marked ") && !q("#binBody .active") && !el("btnZoomSel").disabled', "drag backwards across waveform to highlight a stretch");
  await check('!el("btnSilence").disabled && el("btnSilence").title.includes("Track 1")', "Silence targets the marked track");
  await run('window.savedLength=el("lcdTotal").textContent; click("btnSilence")');
  await check('el("btnSilence").textContent==="Restore" && savedLength===el("lcdTotal").textContent && el("mixClose").checked', "silence ignores Close gaps and keeps the highlight");
  await run('click("btnSilence")');
  await check('el("btnSilence").textContent==="Silence" && el("statusMsg").textContent.includes("Restored sound")', "restore the same selection in place");
  await run('click("mixArrange"); click("rtMark")');
  await check('!el("rtMark").hidden && el("rtIn").value !== "0:00.000" && !el("rtApply").disabled', "use a timeline highlight as an excerpt");
  await run('click("rtCancel")');
  await run('key("Enter")');
  await check('el("btnPlay").title.startsWith("Pause") && el("lcdTime").textContent !== "0:00.000"', "play the highlighted stretch");
  await run('click("btnStop"); click("btnHome")');
  await drag(2, 60, body, 8); // Shift
  await check('el("lcdTime").textContent === "0:00.000" && !q("#binBody .active")', "Shift selects from the playhead");
  await drag(52, 92, 12);
  await mouse("mouseMoved", 15, 12, 0);
  await check('el("wave").style.cursor === "text" && q("#binBody .active")', "drag title to move the piece");
  await run('click("btnUndo"); click("mixClose")'); // Leave the gap visible after trimming.
  await drag(3, 42, 12);
  await mouse("mouseMoved", 15, 12, 0);
  await check('el("wave").style.cursor === "text"', "drag title handle to trim from zero");
  await run('click("btnUndo"); click("mixClose")');
  await mouse("mouseMoved", 3, 12, 0);
  await check('el("wave").style.cursor === "ew-resize"', "undo restores the title handle");
  await run('window.put = TBHistory.put; TBHistory.put = async () => { throw Error("test write failure"); }; setField(el("tagAlbum"),"New mix title")');
  await until('el("saveState").textContent === "Save failed"');
  await run('TBHistory.put = window.put; setField(el("tagAlbum"),"Recovered mix")');
  await until('el("saveState").textContent === "Saved"');
  await check('TBHistory.list().then(list => list.some(x => x.title === "Recovered mix"))', "autosave reports failure and recovery");
  await run('window.oldTotal=el("lcdTotal").textContent; click("mixArrange"); setField(el("rtTrack"),"all")');
  await check('el("dlgRoutine").open && document.querySelectorAll(".rt-link").length === 2 && el("rtApply").textContent.includes("all")', "explicitly arrange the layered demo in sequence");
  await run('click("rtPause"); click("rtCancel")');
  await check('oldTotal === el("lcdTotal").textContent && el("btnBefore").ariaPressed === "true"', "cancel preserves the mix and comparison mode");
  await run('click("mixNew")');
  await until('!el("mixWelcome").hidden');
  // Exercise the normal multi-file import path with independent WAV files.
  await run(`
    const files = new DataTransfer();
    for (const [name,hz] of [["First",220],["Second",430]]) {
      const data = Float32Array.from({length: 5*48000}, (_,i) => .15*Math.sin(i*hz*Math.PI/24000));
      files.items.add(new File([TBEncode.wav({sampleRate:48000, length:data.length, channels:[data]})], name + ".wav"));
    }
    const input = el("mixInput");
    input.click = () => {input.files = files.files; input.dispatchEvent(new Event("change"))};
    click("mixMergeFiles");
    delete input.click;
  `);
  await until('el("dlgRoutine").open && el("rtTitle").textContent.includes("Second")');
  await check('el("rtLength").textContent.includes("0:10.00") && el("rtCut").ariaPressed === "true"', "two files open in order with no gap");
  await check('el("dlgRoutine").clientWidth >= el("dlgRoutine").scrollWidth && el("rtApply").getBoundingClientRect().bottom < innerHeight', "merge fits compact window");
  await run('click("rtFixed"); click("rtBlend")');
  await check('el("rtApply").disabled && !el("rtError").hidden', "no earlier audio for a fixed crossfade");
  await run('click("rtFixed"); click("rtLoop"); click("rtPlay")');
  await until('el("rtTime").textContent.includes(":") && el("btnLoop").ariaPressed === "true"');
  await run('click("rtPause")');
  await until('el("rtTime").textContent.includes(":") && el("rtLength").textContent.includes("0:10.50")');
  await run('click("rtCancel")');
  await check('el("btnLoop").ariaPressed === "false" && el("lcdTotal").textContent.includes("0:10")', "audition changes during a loop, cancel stops playback");
  await run('click("mixArrange"); q(".rt-name").click(); setField(el("rtOut"), "oops")');
  await check('el("rtApply").disabled && el("rtPlay").disabled', "invalid section time blocked");
  await run('setField(el("rtOut"), "0:03"); document.querySelectorAll(".rt-name")[1].click(); setField(el("rtIn"),"2"); q(".rt-link").click(); click("rtFixed"); click("rtBlend")');
  await check('el("rtInfo").textContent.includes("0:03.00") && el("rtLength").textContent.includes("0:06.00") && !el("rtApply").disabled', "fixed hit after trimming two real files");
  await run('click("rtPause"); click("rtApply")');
  await check('!el("dlgRoutine").open && el("lcdTotal").textContent.includes("0:06")', "apply arrangement");
  await run('click("btnUndo")');
  await check('el("lcdTotal").textContent.includes("0:10")', "one undo restores both full songs");
  await run('click("btnRedo"); window.lastWave = null; click("btnShowExport"); setField(el("optFormat"),"wav"); click("btnExport")');
  await until("!!lastWave");
  await check(`(async () => {
    const ctx = new OfflineAudioContext(2,1,48000);
    const wav = await ctx.decodeAudioData(await lastWave.arrayBuffer()), ch = wav.getChannelData(0);
    // Check the source on each side away from the export fades. Count upward zero crossings for one second.
    const frequency = s => ch.subarray(s*48000,(s+1)*48000).reduce((n,x,i,a) => n + (x > 0 && a[i-1] <= 0),0);
    return wav.length === 6*48000 && ch.subarray(120000,144000).every(v => !v)
      && Math.abs(frequency(1)-220) <= 1 && Math.abs(frequency(4)-430) <= 1;
  })()`, "rendered WAV has a half second of silence ending at 0:03");
  await run('click("mixArrange"); q(".rt-row button:last-child").click()');
  await check('q(".rt-name").textContent.includes("Second")', "reorder by one position");
  const [x0, x1, mid] = await run(`(() => { const r=el("rtWave").getBoundingClientRect();
    return [r.left + .3*r.width, r.left + .8*r.width, r.top + r.height/2]; })()`);
  await mouse("mousePressed",x0-left,mid-top,1);
  await mouse("mouseMoved",x1-left,mid-top,1);
  await mouse("mouseReleased",x1-left,mid-top,0);
  await check('Math.abs(parseFloat(el("rtIn").value.split(":")[1])-1.5)<.02 && Math.abs(parseFloat(el("rtOut").value.split(":")[1])-4)<.02', "drag to select an excerpt in the merge window");
  await run('click("rtCancel")');
  await until('el("saveState").textContent === "Saved"');
  await check('TBHistory.list().then(list => list.some(x => x.title === "My mix" && x.duration === 6 && x.state.mix.clips[1].at === 3 && x.state.mix.clips[0].b === 2.5))', "History saved transition timing, cancel kept earlier order");
  // Move the second tone to track 2 at zero, then silence the middle of track 1.
  await run('click("btnHome"); click("btnZoomFit"); setField(el("mixSoft"),"0")');
  const [px, lane] = await run('[el("wave").getBoundingClientRect().width/8, q("#trackList .thead").offsetHeight]');
  await mouse("mousePressed",4*px,10,1);
  await mouse("mouseMoved",px,lane+10,1);
  await mouse("mouseReleased",px,lane+10,0);
  await check('el("lcdTotal").textContent.includes("0:03")', "two tracks start together");
  await drag(0.6*px, 1.9*px, lane-12, 1);
  await run('click("btnSilence")');
  await until('el("saveState").textContent === "Saved"');
  await check(`TBHistory.list().then(rows => rows.some(x => x.title==="My mix" && x.duration===3 &&
    x.state.mix.clips[0].silences?.length===1 && !x.state.mix.clips[1].silences && x.state.mix.clips.every(c=>c.at===0)))`, "saved silence affects only the highlighted track");
  await run('window.lastWave=null; click("btnShowExport"); click("btnExport")');
  await until("!!lastWave");
  await check(`(async () => {
    const wav = await new OfflineAudioContext(2,1,48000).decodeAudioData(await lastWave.arrayBuffer());
    const ch = wav.getChannelData(0);
    function amplitude(hz, start) {
      let x=0,y=0;
      for(let i=start*48000; i<start*48000+9600; i++){
        const phase=2*Math.PI*i*hz/48000;
        x+=ch[i]*Math.sin(phase); y+=ch[i]*Math.cos(phase);
      }
      return Math.hypot(x,y)/4800;
    }
    return wav.length===3*48000 && amplitude(220,.25)>.01 && amplitude(220,1)<.0001 &&
      amplitude(430,1)>.01 && amplitude(220,2)>.01;
  })()`, "export plays Track 2 alone in the highlight and Track 1 returns on time");
  await run('click("btnUndo")');
  await until('el("saveState").textContent === "Saved"');
  await check('TBHistory.list().then(rows => rows.some(x => x.title==="My mix" && x.duration===3 && x.state.mix.clips.every(c=>!c.silences)))', "one Undo restores the original layers");
  for (const width of [760,900,1041,1360,1440]) {
    await size(width);
    await check('el("btnSilence").querySelector("span").offsetWidth && el("btnZoomFit").getBoundingClientRect().right <= innerWidth && q(".transport").offsetHeight < 60', "Silence fits the toolbar at "+width);
  }
  assert.deepEqual(await run("errors"), []);
  console.log("PASS  editor");
};
