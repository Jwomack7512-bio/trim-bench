// Checks the song splitter against synthetic compilations with known song positions.
// Run: node tests/split_test.js
"use strict";
const path = require("path");
const S = require(path.join(__dirname, "..", "app", "split.js"));
const D = require(path.join(__dirname, "..", "app", "demo.js"));

const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

function check(name, truth, songs) {
  // each true transition is the span between one song's end and the next one's start
  const trans = [];
  for (let i = 1; i < truth.length; i++) {
    const a = Math.min(truth[i - 1].end, truth[i].start), b = Math.max(truth[i - 1].end, truth[i].start);
    trans.push({ a: a - 1.5, b: b + 1.5, kind: truth[i].transition });
  }
  const cuts = [];
  for (let i = 1; i < songs.length; i++) cuts.push((songs[i - 1].end + songs[i].start) / 2);
  let hit = 0;
  const missed = [];
  for (const tr of trans) {
    if (cuts.some((c) => c >= tr.a && c <= tr.b)) hit++;
    else missed.push(`${tr.kind} @ ${fmt(tr.a + 1.5)}`);
  }
  const extra = cuts.filter((c) => !trans.some((tr) => c >= tr.a && c <= tr.b)).map(fmt);
  const ok = hit === trans.length && extra.length === 0;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${hit}/${trans.length} transitions found, ${songs.length} songs` +
    (missed.length ? `\n      missed: ${missed.join(", ")}` : "") + (extra.length ? `\n      extra cuts: ${extra.join(", ")}` : ""));
  return ok;
}

(async () => {
  let all = true;
  const cases = [
    ["demo (5 songs)", { sampleRate: 44100 }, { minLen: 25 }],
    ["10 songs, mixed transitions", { long: true, songs: 10, seed: 3, sampleRate: 22050 }, { minLen: 45 }],
    ["10 songs, same band", { long: true, songs: 10, seed: 5, sameBand: true, sampleRate: 22050 }, { minLen: 45 }],
    ["12 songs, seed 9", { long: true, songs: 12, seed: 9, sampleRate: 22050 }, { minLen: 45 }],
    ["7 songs, breakdown and crossfade", { long: true, songs: 7, seed: 14, sampleRate: 22050 }, { minLen: 45 }],
  ];
  for (const [name, settings, opt] of cases) {
    const buf = D.generate(settings);
    const t0 = Date.now();
    const prep = await S.prepare(buf);
    const F = await S.analyze(buf, prep);
    const ms = Date.now() - t0;
    console.log(`\n${name} — ${fmt(buf.duration)} long, analysed in ${ms} ms; transitions: ` +
      buf.truth.slice(1).map((s) => s.transition).join(", "));
    const n = buf.truth.length;
    all = check("given the count", buf.truth, S.detect(prep, F, Object.assign({ count: n }, opt)).songs) && all;
    all = check("automatic count", buf.truth, S.detect(prep, F, Object.assign({ sensitivity: 0.5 }, opt)).songs) && all;
    if (process.argv.includes("-v")) {
      const r = S.detect(prep, F, Object.assign({ count: n }, opt));
      for (const c of r.candidates.slice().sort((a, b) => b.score - a.score).slice(0, n + 4))
        console.log(`      cand ${fmt(c.t)} score ${c.score.toFixed(2)} dip ${c.dip.toFixed(2)} nov ${c.nov.toFixed(2)} raw ${c.raw.toFixed(2)} sil ${c.sil.toFixed(2)}`);
      for (let i = 1; i < buf.truth.length; i++) {
        const t = buf.truth[i - 1].end, { score, parts, hop } = r.curve;
        let best = -1;
        for (let f = Math.floor((t - 4) / hop); f < Math.ceil((buf.truth[i].start + 4) / hop); f++) if (f >= 0 && (best < 0 || score[f] > score[best])) best = f;
        console.log(`      truth ${buf.truth[i].transition.padEnd(13)} ${fmt(t)}: best ${fmt((best + 0.5) * hop)} score ${score[best].toFixed(2)} dip ${parts.dip[best].toFixed(2)} nov ${parts.nov[best].toFixed(2)} raw ${parts.raw[best].toFixed(2)} sil ${parts.sil[best].toFixed(2)}`);
      }
    }
  }

  // tracklist parsing
  const tl = S.parseTracklist("Tracklist:\n00:00 Intro\n1. 03:12 - Second Song\n[7:45] Third (feat. Someone)\n1:02:03 Last one", 4000);
  const tlOk = tl.kind === "starts" && tl.items.length === 4 && tl.items[3].time === 3723 &&
    tl.items[1].title === "Second Song" && tl.items[2].title === "Third (feat. Someone)";
  console.log(`\n${tlOk ? "PASS" : "FAIL"}  tracklist (start times): ${JSON.stringify(tl.items)}`);
  const tl2 = S.parseTracklist("1. Alpha (3:20)\n2. Beta (4:05)\n3. Gamma (2:50)", 615);
  const tl2Ok = tl2.kind === "lengths" && tl2.items[1].title === "Beta" && S.marksFromItems(tl2.items, tl2.kind)[2].start === 445;
  console.log(`${tl2Ok ? "PASS" : "FAIL"}  tracklist (song lengths): ${JSON.stringify(tl2.items)}`);
  all = all && tlOk && tl2Ok;
  console.log(all ? "\nALL PASS" : "\nSOME FAILED");
  process.exitCode = all ? 0 : 1;
})();
