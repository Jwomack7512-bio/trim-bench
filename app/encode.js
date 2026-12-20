/* Trim Bench — file writers: WAV (with INFO tags), MP3 (lamejs + ID3v2.3 tags), ZIP (stored). */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TBEncode = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const utf8 = (s) => new TextEncoder().encode(String(s));

  /* ------------------------------------------------------------ WAV */
  function infoChunk(tags) {
    const items = [["INAM", tags.title], ["IART", tags.artist], ["IPRD", tags.album],
      ["ITRK", tags.track ? String(tags.track) : ""], ["ICRD", tags.year], ["ISFT", "Trim Bench"]]
      .filter(([, v]) => v);
    const parts = items.map(([id, v]) => {
      const b = utf8(v), size = b.length + 1, padded = size + (size & 1);
      const out = new Uint8Array(8 + padded), dv = new DataView(out.buffer);
      for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
      dv.setUint32(4, size, true);
      out.set(b, 8);
      return out;
    });
    const body = parts.reduce((a, p) => a + p.length, 4);
    const out = new Uint8Array(8 + body), dv = new DataView(out.buffer);
    out.set([76, 73, 83, 84], 0); // LIST
    dv.setUint32(4, body, true);
    out.set([73, 78, 70, 79], 8); // INFO
    let o = 12;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  function wav(seg, tags) {
    const ch = seg.channels.length, n = seg.length, sr = seg.sampleRate;
    const info = tags ? infoChunk(tags) : new Uint8Array(0);
    const dataBytes = n * ch * 2, total = 44 + dataBytes + info.length;
    const ab = new ArrayBuffer(total), dv = new DataView(ab);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); dv.setUint32(4, total - 8, true); str(8, "WAVE");
    str(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * ch * 2, true); dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
    str(36, "data"); dv.setUint32(40, dataBytes, true);
    const out = new Int16Array(ab, 44, n * ch);
    for (let c = 0; c < ch; c++) {
      const src = seg.channels[c];
      for (let i = 0, j = c; i < n; i++, j += ch) {
        let s = src[i];
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        out[j] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }
    }
    new Uint8Array(ab).set(info, 44 + dataBytes);
    return new Blob([ab], { type: "audio/wav" });
  }

  /* ------------------------------------------------------------ MP3 */
  function id3(tags) {
    const frames = [];
    const text = (id, value) => {
      if (!value) return;
      const s = String(value), body = new Uint8Array(3 + s.length * 2);
      body[0] = 1; body[1] = 0xFF; body[2] = 0xFE; // UTF-16 with BOM
      for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); body[3 + i * 2] = c & 0xFF; body[4 + i * 2] = c >> 8; }
      const f = new Uint8Array(10 + body.length), dv = new DataView(f.buffer);
      for (let i = 0; i < 4; i++) f[i] = id.charCodeAt(i);
      dv.setUint32(4, body.length);
      f.set(body, 10);
      frames.push(f);
    };
    text("TIT2", tags.title);
    text("TPE1", tags.artist);
    text("TPE2", tags.artist);
    text("TALB", tags.album);
    text("TRCK", tags.track && tags.total ? tags.track + "/" + tags.total : tags.track);
    text("TYER", tags.year);
    text("TSSE", "Trim Bench");
    const size = frames.reduce((a, f) => a + f.length, 0) + 256; // a little padding
    const out = new Uint8Array(10 + size);
    out.set([0x49, 0x44, 0x33, 3, 0, 0], 0);
    out[6] = (size >> 21) & 0x7F; out[7] = (size >> 14) & 0x7F; out[8] = (size >> 7) & 0x7F; out[9] = size & 0x7F;
    let o = 10;
    for (const f of frames) { out.set(f, o); o += f.length; }
    return out;
  }

  async function mp3(seg, kbps, tags, onProgress, isCancelled) {
    const lame = (typeof window !== "undefined" ? window : globalThis).lamejs;
    if (!lame) throw new Error("the MP3 encoder didn't load (are you offline?)");
    const ch = Math.min(2, seg.channels.length);
    let enc;
    try { enc = new lame.Mp3Encoder(ch, seg.sampleRate, kbps); }
    catch (e) { throw new Error("MP3 can't use a " + seg.sampleRate + " Hz sample rate; export WAV instead"); }
    const n = seg.length, BLOCK = 1152, parts = [];
    const l16 = new Int16Array(BLOCK), r16 = new Int16Array(BLOCK);
    const L = seg.channels[0], R = ch > 1 ? seg.channels[1] : null;
    const conv = (src, dst, i0, len) => {
      for (let k = 0; k < len; k++) {
        let s = src[i0 + k];
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        dst[k] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }
    };
    let t = now();
    for (let i = 0; i < n; i += BLOCK) {
      const len = Math.min(BLOCK, n - i);
      conv(L, l16, i, len);
      if (R) conv(R, r16, i, len);
      const a = len === BLOCK ? l16 : l16.subarray(0, len);
      const chunk = R ? enc.encodeBuffer(a, len === BLOCK ? r16 : r16.subarray(0, len)) : enc.encodeBuffer(a);
      if (chunk.length) parts.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length).slice());
      if (now() - t > 30) {
        if (isCancelled && isCancelled()) throw new Error("cancelled");
        if (onProgress) onProgress(i / n);
        await tick();
        t = now();
      }
    }
    const tail = enc.flush();
    if (tail.length) parts.push(new Uint8Array(tail.buffer, tail.byteOffset, tail.length).slice());
    if (onProgress) onProgress(1);
    return new Blob([id3(tags || {}), ...parts], { type: "audio/mpeg" });
  }

  /* ------------------------------------------------------------ ZIP */
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = -1;
    for (let i = 0; i < u8.length; i++) c = (c >>> 8) ^ CRC[(c ^ u8[i]) & 0xFF];
    return (c ^ -1) >>> 0;
  }

  // files: [{name, data: Uint8Array}] -> stored (uncompressed) ZIP with UTF-8 names
  function zip(files) {
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const chunks = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = utf8(f.name), crc = crc32(f.data), size = f.data.length;
      const h = new Uint8Array(30 + name.length), dv = new DataView(h.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true); dv.setUint16(10, time, true); dv.setUint16(12, date, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, size, true); dv.setUint32(22, size, true);
      dv.setUint16(26, name.length, true); dv.setUint16(28, 0, true);
      h.set(name, 30);
      const c = new Uint8Array(46 + name.length), cv = new DataView(c.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true); cv.setUint16(12, time, true); cv.setUint16(14, date, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, size, true); cv.setUint32(24, size, true);
      cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
      c.set(name, 46);
      chunks.push(h, f.data);
      central.push(c);
      offset += h.length + size;
    }
    const cdSize = central.reduce((a, c) => a + c.length, 0);
    const end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, end], { type: "application/zip" });
  }

  /* ------------------------------------------- MP3 in a background worker */
  // Each worker encodes one song at a time, so several songs can encode at once.
  // The worker gets lamejs's own source text prepended, so it never loads files:
  // that keeps it working offline and from file:// pages.
  const WORKER_SRC = `
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === "init") {
    const ok = typeof lamejs === "function" && typeof lamejs.Mp3Encoder === "function";
    self.postMessage(ok ? { type: "ready" } : { type: "fail", error: "lamejs missing" });
    return;
  }
  if (m.type !== "encode") return;
  const L = m.channels[0], R = m.channels[1] || null, ch = R ? 2 : 1;
  let enc;
  try { enc = new lamejs.Mp3Encoder(ch, m.sampleRate, m.kbps); }
  catch (err) { self.postMessage({ type: "error", error: "MP3 can't use a " + m.sampleRate + " Hz sample rate; export WAV instead" }); return; }
  const n = L.length, B = 1152, parts = [], l16 = new Int16Array(B), r16 = new Int16Array(B);
  const conv = (src, dst, i0, len) => { for (let k = 0; k < len; k++) { let s = src[i0 + k]; s = s < -1 ? -1 : s > 1 ? 1 : s; dst[k] = s < 0 ? s * 0x8000 : s * 0x7FFF; } };
  let last = 0;
  for (let i = 0; i < n; i += B) {
    const len = Math.min(B, n - i);
    conv(L, l16, i, len);
    if (R) conv(R, r16, i, len);
    const a = len === B ? l16 : l16.subarray(0, len);
    const c = R ? enc.encodeBuffer(a, len === B ? r16 : r16.subarray(0, len)) : enc.encodeBuffer(a);
    if (c.length) parts.push(new Uint8Array(c.buffer, c.byteOffset, c.length).slice());
    if (i - last > m.sampleRate * 4) { last = i; self.postMessage({ type: "progress", p: i / n }); }
  }
  const t = enc.flush();
  if (t.length) parts.push(new Uint8Array(t.buffer, t.byteOffset, t.length).slice());
  self.postMessage({ type: "done", parts }, parts.map((x) => x.buffer));
};`;

  // Resolves to an encoder object, or null when workers can't be used here.
  function mp3Worker(lameSource) {
    return new Promise((resolve) => {
      let w;
      try { w = new Worker(URL.createObjectURL(new Blob([lameSource, "\nlamejs();\n", WORKER_SRC], { type: "text/javascript" }))); }
      catch (e) { resolve(null); return; }
      const timer = setTimeout(() => { w.terminate(); resolve(null); }, 15000);
      w.onerror = () => { clearTimeout(timer); w.terminate(); resolve(null); };
      w.onmessage = (e) => {
        clearTimeout(timer);
        if (e.data.type !== "ready") { w.terminate(); resolve(null); return; }
        w.onerror = null;
        let pending = null;
        resolve({
          encode(seg, kbps, tags, onProgress) {
            return new Promise((res, rej) => {
              pending = rej;
              w.onmessage = (ev) => {
                const d = ev.data;
                if (d.type === "progress") { if (onProgress) onProgress(d.p); }
                else if (d.type === "done") { if (onProgress) onProgress(1); res(new Blob([id3(tags || {}), ...d.parts], { type: "audio/mpeg" })); }
                else if (d.type === "error") rej(new Error(d.error));
              };
              w.onerror = (ev) => rej(new Error(ev.message || "the MP3 encoder crashed"));
              const chans = seg.channels.slice(0, 2);
              w.postMessage({ type: "encode", channels: chans, sampleRate: seg.sampleRate, kbps }, chans.map((c) => c.buffer));
            });
          },
          terminate() { w.terminate(); if (pending) pending(new Error("cancelled")); pending = null; },
        });
      };
      w.postMessage({ type: "init" });
    });
  }

  return { wav, mp3, mp3Worker, id3, zip };
});
