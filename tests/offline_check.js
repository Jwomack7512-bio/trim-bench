// Opens tests/offline_check.html straight from disk (file://, i.e. offline mode) in a
// headless Edge or Chrome and prints its results.   Run: node tests/offline_check.js
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const browsers = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
];
const exe = browsers.find((p) => fs.existsSync(p));
if (!exe) { console.error("No Edge or Chrome found"); process.exit(2); }

const page = pathToFileURL(path.join(__dirname, "offline_check.html")).href;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tb-check-"));
const port = 9300 + Math.floor(Math.random() * 600);
const proc = spawn(exe, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`,
  `--remote-debugging-port=${port}`, page], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === "page" && t.url.startsWith("file:"));
    } catch (e) { /* not up yet */ }
  }
  if (!target) throw new Error("browser didn't start");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (pending.has(d.id)) { pending.get(d.id)(d.result); pending.delete(d.id); } };
  const evaluate = (expression) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, returnByValue: true } })); });
  let title = "";
  for (let i = 0; i < 240 && title !== "done"; i++) { await sleep(500); title = (await evaluate("document.title")).result.value; }
  const out = (await evaluate("document.getElementById('out').textContent")).result.value;
  console.log(title === "done" ? out : "timed out:\n" + out);
  ws.close();
  const r = JSON.parse(title === "done" ? out : "{}");
  const pass = r.lamejs && r.mp3Worker && r.mp3WorkerBytes > 1000 && r.decodeRate === 48000 && r.indexedDB === true && r.demoSongsFound === 5 && !r.error &&
    r.soundWorker && r.soundSamples === 0 && Math.abs(r.matchedLufs + 14) < 0.5 && r.effectsLength === 0 && r.effectsDifference === 0 && r.flacWorker && r.flacWrongSamples === 0 &&
    (!r.m4a || (r.m4aLengthOff === 0 && r.m4aErrorDb < -15 && r.m4aFrom32k === 48000));
  console.log(pass ? "PASS  offline mode" : "FAIL  offline mode");
  process.exitCode = pass ? 0 : 1;
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => {
  proc.kill();
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* still locked */ } }, 1500);
});
