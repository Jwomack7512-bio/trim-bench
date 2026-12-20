/* Trim Bench — long recordings.
   Decoding a whole 2-hour upload at once needs ~3 GB of memory, more than a browser
   tab gets. For WebM/Opus files (what YouTube serves) we instead index the file's
   clusters and decode only the minutes we need, a piece at a time: each piece is a
   small valid WebM (the original header + a run of clusters) handed to the
   browser's own decoder.
   TBLong.open(arrayBuffer, decodeFn) -> source | null
   source.read(t0, t1)       -> { sampleRate, channels: [Float32Array...] } for exactly [t0, t1)
   source.pieces(sec)        -> async iterator over the whole file in order (for analysis) */
(function (root) {
  "use strict";
  const ID = {
    EBML: 0x1A45DFA3, Segment: 0x18538067, Info: 0x1549A966, Tracks: 0x1654AE6B, Cluster: 0x1F43B675,
    Cues: 0x1C53BB6B, SeekHead: 0x114D9B74, Tags: 0x1254C367, Chapters: 0x1043A770, Attachments: 0x1941A469,
    Timecode: 0xE7, SimpleBlock: 0xA3, BlockGroup: 0xA0, Block: 0xA1, TimecodeScale: 0x2AD7B1, Duration: 0x4489,
    TrackEntry: 0xAE, CodecID: 0x86, CodecDelay: 0x56AA, Audio: 0xE1, SamplingFrequency: 0xB5, Channels: 0x9F,
  };
  const TOP = new Set([ID.Cluster, ID.Cues, ID.SeekHead, ID.Info, ID.Tracks, ID.Tags, ID.Chapters, ID.Attachments, ID.EBML, ID.Segment]);
  const SR = 48000;

  function readId(u8, p) {
    const b = u8[p];
    const len = b & 0x80 ? 1 : b & 0x40 ? 2 : b & 0x20 ? 3 : b & 0x10 ? 4 : 0;
    if (!len || p + len > u8.length) throw new Error("bad element id");
    let v = 0;
    for (let i = 0; i < len; i++) v = v * 256 + u8[p + i];
    return [v, len];
  }
  function readSize(u8, p) {
    const b = u8[p];
    let len = 1, mask = 0x80;
    while (len <= 8 && !(b & mask)) { len++; mask >>= 1; }
    if (len > 8 || p + len > u8.length) throw new Error("bad element size");
    let v = b & (mask - 1), ones = v === mask - 1;
    for (let i = 1; i < len; i++) { v = v * 256 + u8[p + i]; if (u8[p + i] !== 0xFF) ones = false; }
    return [ones ? -1 : v, len];
  }
  const uint = (u8, a, b) => { let v = 0; for (let i = a; i < b; i++) v = v * 256 + u8[i]; return v; };
  function float(u8, a, b) {
    const dv = new DataView(u8.buffer, u8.byteOffset + a, b - a);
    return b - a === 4 ? dv.getFloat32(0) : dv.getFloat64(0);
  }
  // children of an element: [{id, start, data, end}]
  function children(u8, a, b, stopAtTop) {
    const out = [];
    let p = a;
    while (p < b) {
      const [id, il] = readId(u8, p);
      if (stopAtTop && TOP.has(id)) break;
      const [sz, sl] = readSize(u8, p + il);
      const data = p + il + sl, end = sz < 0 ? b : Math.min(b, data + sz);
      out.push({ id, start: p, data, end });
      p = end;
    }
    return { list: out, end: p };
  }
  function sizeVint8(n) { // 8-byte size field
    const out = new Uint8Array(8);
    out[0] = 0x01;
    for (let i = 7; i >= 1; i--) { out[i] = n % 256; n = Math.floor(n / 256); }
    return out;
  }

  function parse(u8) {
    let [id, il] = readId(u8, 0);
    if (id !== ID.EBML) return null;
    let [sz, sl] = readSize(u8, il);
    const ebml = u8.subarray(0, il + sl + sz);
    let p = ebml.length;
    [id, il] = readId(u8, p);
    if (id !== ID.Segment) return null;
    [sz, sl] = readSize(u8, p + il);
    const segData = p + il + sl, segEnd = sz < 0 ? u8.length : Math.min(u8.length, segData + sz);
    let info = null, tracks = null, scale = 1e6, duration = 0, codec = "", channels = 2, rate = SR, codecDelay = 0;
    const clusters = [];
    p = segData;
    while (p < segEnd) {
      let el;
      try {
        [id, il] = readId(u8, p);
        [sz, sl] = readSize(u8, p + il);
      } catch (e) { break; } // damaged tail
      const data = p + il + sl;
      let end = sz < 0 ? children(u8, data, segEnd, true).end : Math.min(segEnd, data + sz);
      if (id === ID.Info) {
        info = { start: p, data, end };
        for (const c of children(u8, data, end).list) {
          if (c.id === ID.TimecodeScale) scale = uint(u8, c.data, c.end);
          if (c.id === ID.Duration) duration = float(u8, c.data, c.end);
        }
      } else if (id === ID.Tracks) {
        tracks = { start: p, end };
        for (const t of children(u8, data, end).list) {
          if (t.id !== ID.TrackEntry) continue;
          for (const c of children(u8, t.data, t.end).list) {
            if (c.id === ID.CodecID) codec = String.fromCharCode(...u8.subarray(c.data, c.end));
            if (c.id === ID.CodecDelay) codecDelay = uint(u8, c.data, c.end);
            if (c.id === ID.Audio) for (const a of children(u8, c.data, c.end).list) {
              if (a.id === ID.Channels) channels = uint(u8, a.data, a.end);
              if (a.id === ID.SamplingFrequency) rate = float(u8, a.data, a.end);
            }
          }
        }
      } else if (id === ID.Cluster) {
        let tc = 0;
        const kids = children(u8, data, end, true);
        if (sz < 0) end = kids.end;
        for (const c of kids.list) if (c.id === ID.Timecode) { tc = uint(u8, c.data, c.end); break; }
        clusters.push({ start: p, end, tc, kids: kids.list.length });
      }
      el = end;
      if (el <= p) break;
      p = el;
    }
    if (!info || !tracks || !clusters.length) return null;
    const secs = (tc) => (tc * scale) / 1e9;
    for (const c of clusters) c.t = secs(c.tc);
    duration = duration ? secs(duration) : 0;
    if (!duration) { // estimate from the last block of the last cluster
      const last = clusters[clusters.length - 1];
      let rel = 0;
      for (const k of children(u8, last.start + readId(u8, last.start)[1] + readSize(u8, last.start + readId(u8, last.start)[1])[1], last.end, true).list) {
        if (k.id === ID.SimpleBlock) { const [, tl] = readSize(u8, k.data); rel = new DataView(u8.buffer, u8.byteOffset + k.data + tl, 2).getInt16(0); }
      }
      duration = last.t + secs(rel) + 0.02;
    }
    // the Info element without its Duration (each piece is a short file)
    const kept = children(u8, info.data, info.end).list.filter((c) => c.id !== ID.Duration);
    const body = kept.reduce((n, c) => n + (c.end - c.start), 0);
    const infoBytes = new Uint8Array(4 + 8 + body);
    infoBytes.set([0x15, 0x49, 0xA9, 0x66], 0);
    infoBytes.set(sizeVint8(body), 4);
    let o = 12;
    for (const c of kept) { infoBytes.set(u8.subarray(c.start, c.end), o); o += c.end - c.start; }
    return {
      ebml, infoBytes, tracksBytes: u8.subarray(tracks.start, tracks.end), clusters, duration, codec,
      channels, rate, codecDelay: codecDelay / 1e9,
    };
  }

  // samples in one Opus packet, from its TOC byte (RFC 6716 section 3.1)
  function opusSamples(u8, p, end) {
    const toc = u8[p], cfg = toc >> 3, code = toc & 3;
    const ms = cfg < 12 ? [10, 20, 40, 60][cfg & 3] : cfg < 16 ? [10, 20][cfg & 1] : [2.5, 5, 10, 20][cfg & 3];
    const frames = code === 0 ? 1 : code < 3 ? 2 : (p + 1 < end ? u8[p + 1] & 0x3F : 1);
    return Math.round(frames * ms * 48);
  }
  // Exact sample position of every cluster, counting the packets before it.
  function countSamples(u8, w) {
    let total = 0;
    for (const c of w.clusters) {
      c.s0 = total;
      const [, il] = readId(u8, c.start), [, sl] = readSize(u8, c.start + il);
      for (const k of children(u8, c.start + il + sl, c.end, true).list) {
        let b = -1, e = k.end;
        if (k.id === ID.SimpleBlock) b = k.data;
        else if (k.id === ID.BlockGroup) {
          const blk = children(u8, k.data, k.end).list.find((x) => x.id === ID.Block);
          if (blk) { b = blk.data; e = blk.end; }
        }
        if (b < 0) continue;
        const [, tl] = readSize(u8, b);
        const flags = u8[b + tl + 2];
        if (flags & 0x06) return false; // laced blocks: fall back to timestamps
        total += opusSamples(u8, b + tl + 3, e);
      }
    }
    w.totalSamples = total;
    return true;
  }

  const SEGMENT_UNKNOWN = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]);

  function open(ab, decode, opts) {
    opts = opts || {};
    const u8 = new Uint8Array(ab);
    let w;
    try { w = parse(u8); } catch (e) { w = null; }
    if (!w || !/^A_(OPUS|VORBIS)$/.test(w.codec)) return null;
    const cl = w.clusters;
    const PRE = 0.25; // decoder warm-up before the part we keep
    const pre = Math.round(w.codecDelay * SR); // Opus start-up samples, dropped from the very start
    const exact = w.codec === "A_OPUS" && countSamples(u8, w);
    // Where piece output sample 0 falls, for a piece starting at cluster k (seconds):
    // counted packets when possible, else the cluster's (millisecond-rounded) timestamp.
    const startOf = (k) => (exact ? (cl[k].s0 - pre) / SR : cl[k].t);
    if (exact) {
      for (const c of cl) c.t = Math.max(0, (c.s0 - pre) / SR);
      w.duration = Math.max(0, (w.totalSamples - pre) / SR);
    }
    // A piece that doesn't start at the beginning is decoded slightly differently
    // (the decoder may or may not drop start-up samples); measured once, then reused.
    let shift = opts.shift != null ? opts.shift : null;

    function clusterAt(t) { // last cluster starting at or before t
      let lo = 0, hi = cl.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cl[m].t <= t) lo = m; else hi = m - 1; }
      return lo;
    }
    async function decodeClusters(k0, k1) {
      const blob = new Blob([w.ebml, SEGMENT_UNKNOWN, w.infoBytes, w.tracksBytes, u8.subarray(cl[k0].start, cl[k1].end)]);
      return decode(await blob.arrayBuffer());
    }
    async function calibrate() {
      // Find how a mid-file piece lines up, by matching it against a piece decoded from earlier on.
      if (shift != null) return shift;
      shift = 0;
      if (cl.length < 2) return shift;
      const k = 1, k1 = Math.min(cl.length - 1, 2);
      const a = await decodeClusters(0, k1), b = await decodeClusters(k, k1);
      const A = a.getChannelData(0), B = b.getChannelData(0);
      const expect = Math.round(startOf(k) * SR); // where b's sample 0 is if nothing is dropped
      const probe = 4800, from = 9600; // compare 0.1 s, well past b's warm-up
      let best = 0, bestErr = Infinity;
      for (let d = -1200; d <= 1200; d++) {
        let err = 0;
        for (let i = 0; i < probe; i += 3) {
          const ai = expect + d + from + i;
          if (ai < 0 || ai >= A.length || from + i >= B.length) { err = Infinity; break; }
          const x = A[ai] - B[from + i];
          err += x * x;
        }
        if (err < bestErr) { bestErr = err; best = d; }
      }
      shift = -best / SR; // b sample 0 sits at startOf(k) + best/SR
      return shift;
    }
    async function read(t0, t1) {
      t0 = Math.max(0, t0);
      t1 = Math.min(w.duration, t1);
      // whole-sample boundaries, so back-to-back reads join without a gap or overlap
      const g0 = Math.round(t0 * SR), n = Math.max(0, Math.round(t1 * SR) - g0);
      t0 = g0 / SR;
      const out = [];
      for (let c = 0; c < w.channels; c++) out.push(new Float32Array(n));
      if (!n) return { sampleRate: SR, channels: out };
      await calibrate();
      const k0 = clusterAt(Math.max(0, t0 - PRE)), k1 = clusterAt(Math.max(0, t1 - 1e-6));
      const buf = await decodeClusters(k0, k1);
      const origin = k0 === 0 ? 0 : startOf(k0) - shift;
      const i0 = g0 - Math.round(origin * SR);
      for (let c = 0; c < out.length; c++) {
        const src = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1));
        const a = Math.max(0, i0), b = Math.min(src.length, i0 + n);
        if (b > a) out[c].set(src.subarray(a, b), a - i0);
      }
      return { sampleRate: SR, channels: out };
    }
    async function* pieces(sec) {
      sec = sec || 60;
      for (let t = 0; t < w.duration; t += sec) {
        const r = await read(t, Math.min(w.duration, t + sec));
        yield { t0: t, channels: r.channels };
      }
    }
    return {
      long: true, sampleRate: SR, numberOfChannels: w.channels, duration: w.duration,
      length: Math.round(w.duration * SR), clusters: cl.length, codec: w.codec,
      read, pieces, calibrate, exact, _shift: () => shift, _starts: () => cl.map((c) => c.s0),
    };
  }

  root.TBLong = { open, parse };
})(typeof self !== "undefined" ? self : globalThis);
