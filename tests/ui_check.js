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
  await until('document.readyState === "complete"');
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
  await run('window.put = TBHistory.put; TBHistory.put = async () => { throw Error("test write failure"); }; setField(el("tagAlbum"),"New mix title")');
  await until('el("saveState").textContent === "Save failed"');
  await run('TBHistory.put = window.put; setField(el("tagAlbum"),"Recovered mix")');
  await until('el("saveState").textContent === "Saved"');
  await check('TBHistory.list().then(list => list.some(x => x.title === "Recovered mix"))', "autosave reports failure and recovery");
  assert.deepEqual(await run("errors"), []);
  console.log("PASS  editor");
};
