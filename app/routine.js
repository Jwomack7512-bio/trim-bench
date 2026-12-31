/* Trim Bench — edit an ordered track on a private copy. Use the normal mix
   renderer for listening, including effects, overlapping layers and matching. */
(function (root) {
  "use strict";
  root.TBRoutine = function (A, { X, nameOf, itemOf, ready, snapshot, job, apply, place, hears, outputLength }) {
    const M = root.TBMix, { $, S, P, fmt, clamp } = A;
    const dialog = $("dlgRoutine"), order = $("rtOrder"), track = $("rtTrack"), wave = $("rtWave");
    const seconds = $("rtSeconds"), fixed = $("rtFixed"), play = $("rtPlay"), loop = $("rtLoop");
    const styles = ["rtCut", "rtBlend", "rtPause"];
    const F = root.TBForms, suggestion = $("rtSuggestion"), tempo = $("rtTempo");
    let smart, generation = 0, solo = null, splitView = true, gainTimer;
    const pair = $("rtPair"), step = $("rtStep");
    function clearSmart() {
      generation++; smart = null;
      suggestion.hidden = $("rtTempoLabel").hidden = $("rtSmartNote").hidden = true;
      $("rtSmart").disabled = false;
    }
    const kind = (gap) => Math.abs(gap) <= M.TOUCH ? 0 : gap < 0 ? 1 : 2;
    const secs = (v) => +Math.abs(v).toFixed(3) + " s";
    const caption = (gap) => ["Hard cut", "Crossfade · " + secs(gap), "Pause · " + secs(gap)][kind(gap)];
    let draft, original, view, index, join, base, style, frame, drag, invalid, scope, highlight;
    const piece = () => draft.clips[index];
    const incoming = () => draft.clips[index + 1];
    const hit = () => Math.max(M.endOf(piece()), incoming().at);
    // Keep an excerpt within the song it came from, including when multiple
    // songs share one recording. Never expose a removed part of a joined song.
    function bounds(c) {
      const it = itemOf(c), rec = X.recs.get(c.rec);
      const part = it?.parts?.find((p) => p.a <= c.a + 1e-6 && p.b >= c.b - 1e-6);
      const range = part || (it?.parts ? c : it || c.of);
      return { a: Math.min(c.a, range.a), b: Math.min(rec.dur, Math.max(c.b, range.b)) };
    }
    function message(text, block = false) {
      const reason = draft && M.conflict(draft.mix);
      if (reason) { text = reason; block = true; }
      invalid = block;
      $("rtError").classList.toggle("blocked", block);
      $("rtError").textContent = text;
      $("rtError").hidden = !text;
      play.disabled = $("rtApply").disabled = block;
      for (const s of sides) s.listen.disabled = block;
    }
    function halt() {
      clearTimeout(gainTimer);
      cancelAnimationFrame(frame);
      A.stopPlay();
      solo = null;
      for (const s of sides) {
        s.cursor.hidden = true;
        s.listen.textContent = s.label;
        s.listen.setAttribute("aria-pressed", false);
      }
      $("rtCursor").hidden = true;
      play.textContent = join ? "Preview together" : "Play section";
      $("rtTime").textContent = "";
    }
    function finish(save) {
      clearSmart();
      halt();
      A.setBefore(view.before);
      dialog.close();
      if (save && snapshot() !== JSON.stringify({ mix: draft.mix })) apply(draft.mix, join ? incoming() : piece());
      else { A.setView(view.t0, view.t1); A.seek(view.at); }
      draft = drag = null;
    }
    $("rtCancel").onclick = () => finish(false);
    dialog.oncancel = (e) => { e.preventDefault(); finish(false); };
    $("rtApply").onclick = () => {
      if (snapshot() !== original) { message("The mix changed. Cancel and reopen Merge songs to use the latest edits.", true); return; }
      if (M.conflict(draft.mix)) { message(""); return; }
      if (!invalid) finish(true);
    };

    function button(label, fn, title) {
      const el = document.createElement("button");
      el.type = "button"; el.textContent = label; el.title = title || label;
      el.onclick = fn;
      return el;
    }
    function listing() {
      const scroll = order.scrollTop;
      order.replaceChildren();
      draft.clips.forEach((c, k) => {
        const row = document.createElement("div");
        row.className = "rt-row";
        const cell = button((k + 1) + ". " + nameOf(c), () => choose(k, false));
        cell.className = "rt-name";
        row.draggable = true;
        row.ondragstart = (e) => { e.dataTransfer.setData("application/x-trimbench-piece", String(k)); };
        row.ondragover = (e) => { e.preventDefault(); row.classList.add("rt-drop"); };
        row.ondragleave = () => row.classList.remove("rt-drop");
        row.ondrop = (e) => {
          e.preventDefault(); row.classList.remove("rt-drop");
          const from = e.dataTransfer.getData("application/x-trimbench-piece");
          if (from && draft.clips[+from] && +from !== k) move(+from, k - Number(from));
        };
        cell.title += " · Drag to reorder or press Alt + Up / Down";
        cell.onkeydown = (e) => {
          if (!e.altKey || !["ArrowUp","ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          const step = e.key === "ArrowUp" ? -1 : 1;
          if (draft.clips[k + step]) move(k, step);
        };
        cell.setAttribute("aria-pressed", !join && k === index);
        const len = document.createElement("small");
        row.append(cell, len);
        for (const step of [-1, 1]) {
          const label = "Move " + nameOf(c) + (step < 0 ? " earlier" : " later");
          const b = button(step < 0 ? "↑" : "↓", () => move(k, step), label);
          b.setAttribute("aria-label", label);
          b.disabled = !draft.clips[k + step]; row.append(b);
        }
        order.append(row);
        if (k < draft.gaps.length) {
          const t = button(caption(draft.gaps[k]), () => choose(k, true), "Edit transition after " + nameOf(c));
          t.className = "rt-link"; t.setAttribute("aria-pressed", join && index === k);
          order.append(t);
        }
      });
      order.scrollTop = scroll;
      if(dialog.classList.contains("cut-view")){
        const select=$("rtSoloPiece");
        select.replaceChildren(...draft.clips.map((c,i)=>new Option((i+1)+". "+nameOf(c),i)));
        select.value=String(index);
        return;
      }
      const active = order.querySelector('[aria-pressed="true"]');
      active.focus({ preventScroll: true }); active.scrollIntoView({ block: "nearest" });
    }
    function changed() {
      track.disabled = true; // changing scope would discard the current draft
      track.title = "Apply or cancel before changing tracks";
    }
    function move(k, d) {
      const cs = draft.clips;
      cs.splice(k + d, 0, cs.splice(k,1)[0]);
      const reduced = M.arrange(draft);
      changed(); choose(k + d, false);
      if (reduced) message("Crossfade shortened to fit the new order.");
    }
    function append(it) {
      const { mix, track, gaps, clips } = draft, k = clips.length;
      const ps = place(it, k ? M.endOf(clips[k - 1]) : 0, track, { mix, exact: true });
      for (const p of ps) { if (clips.length) gaps.push(0); clips.push(p); }
      changed(); choose(k, false);
    }
    $("rtAdd").onclick = () => append(X.mix.bin.find((it) => it.id === +$("rtSource").value));
    $("rtCopy").onclick = () => {
      draft.clips.splice(index + 1, 0, M.put(draft.mix, piece()));
      draft.gaps.splice(index, 0, 0);
      M.arrange(draft); changed(); choose(index + 1, false);
    };
    $("rtRemove").onclick = () => {
      const p = piece();
      draft.mix.clips = draft.mix.clips.filter((c) => c !== p);
      draft.clips.splice(index, 1);
      draft.gaps.splice(Math.max(0, index - 1), 1);
      M.arrange(draft); changed(); choose(Math.min(index, draft.clips.length - 1), false);
    };
    $("rtCloseGaps").onclick = () => {
      draft.gaps = draft.gaps.map((g) => Math.min(g, 0));
      M.arrange(draft); changed(); choose(index, join);
    };
    function duration() {
      $("rtRemove").disabled = draft.clips.length < 2;
      $("rtCloseGaps").disabled = !draft.gaps.some((g) => g > M.TOUCH);
      // Keep the same buttons under the pointer when a time field loses focus.
      order.querySelectorAll(".rt-row small").forEach((el, k) => { el.textContent = fmt(M.lenOf(draft.clips[k]), 1); });
      order.querySelectorAll(".rt-link").forEach((el, k) => { el.textContent = caption(draft.gaps[k]); });
      const length = outputLength(draft.mix), diff = length - outputLength(), left = draft.mix.target - length;
      $("rtLength").textContent = "Mix " + fmt(length, 2) + (Math.abs(diff) < 0.001 ? "" : " (" + (diff > 0 ? "+" : "−") + secs(diff) + ")")
        + (draft.mix.target ? " · " + secs(left) + (left < 0 ? " over" : " left") : "");
    }
    function choose(k, transition) {
      clearSmart();
      index = k; join = transition; drag = null;
      halt(); message("");
      const p = piece();
      $("rtTrim").hidden = join; $("rtJoin").hidden = !join;
      $("rtFocus").hidden = !join;
      wave.classList.toggle("trimming", !join);
      wave.style.cursor = "";
      $("rtTitle").textContent = nameOf(p) + (join ? "  →  " + nameOf(incoming()) : "");
      $("rtTitle").title = $("rtTitle").textContent;
      if (join) {
        base = { p: { ...p }, c: { ...incoming() } };
        const gap = draft.gaps[index];
        style = kind(gap); fixed.checked = false;
        $("rtAnchor").textContent = fmt(hit(), 2);
        const options = [0.1, 0.25, 0.5, 1, 1.5, 2, 3, 4, 5];
        if (style && !options.includes(Math.abs(gap))) options.push(Math.abs(gap));
        seconds.replaceChildren(...options.sort((a,b) => a-b).map((v) => new Option(secs(v), v)));
        seconds.value = String(style ? Math.abs(gap) : 1);
        describe();
      } else {
        $("rtMark").hidden = highlight?.id !== p.id;
        fields();
      }
      listing(); duration(); showView();
    }
    function describe() {
      step.disabled = fixed.checked;
      $("rtSmart").disabled = fixed.checked;
      $("rtSmart").title = fixed.checked ? "Turn off Keep hit time to search for different cut points." : "Compare suggested musical transitions";
      styles.forEach((id, k) => {
        $(id).classList.toggle("on", style === k);
        $(id).setAttribute("aria-pressed", style === k);
      });
      seconds.disabled = !style;
      const custom = piece().fx?.fo != null || incoming().fx?.fi != null;
      const timing = draft.gaps[index] < -M.TOUCH
        ? "Starts at " + fmt(incoming().at, 2) + " · Full level at " + fmt(hit(), 2) + ". "
        : "Next song at " + fmt(incoming().at, 2) + ". ";
      $("rtInfo").textContent = custom ? "Choosing a transition replaces the fades at this join." :
        timing + (fixed.checked ? "Turn off Keep hit time to change the cuts." :
        "Keep hit time uses earlier audio or trims the outgoing song.");
    }
    function changeJoin(next) {
      clearSmart();
      const playing = !!P.plan, side = solo;
      halt();
      if (next !== style && next) seconds.value = next === 1 ? "1" : "0.5";
      style = next;
      const gap = [0, -Number(seconds.value), Number(seconds.value)][style];
      try {
        M.transition(draft, index, base, gap, fixed.checked, bounds(base.p), bounds(base.c));
      } catch (e) {
        describe(); message(e.message, true); draw(); return;
      }
      changed(); message(""); describe(); duration(); draw();
      if (playing) listen(side);
    }
    styles.forEach((id, k) => $(id).onclick = () => changeJoin(k));
    seconds.onchange = fixed.onchange = () => changeJoin(style);
    function quiet(c, t, range) {
      const a = Math.max(t - 1.4, range.a), b = Math.min(t + 1.4, range.b);
      const d = A.columns(a,b,140,X.recs.get(c.rec));
      let cost = Infinity, best = t;
      for (let i=0; i<140; i++) {
        const pos = a + (i+.5)*(b-a)/140, score = d.rm[i] + .015*Math.abs(pos-t);
        if (d.has[i] && score < cost) { cost = score; best = pos; }
      }
      return best;
    }
    function compare() {
      const playing = !!P.plan, match = draft.mix.match, side = solo;
      halt();
      const choice = smart.choices[+suggestion.value].draft;
      const adjusted = smart.tempo && F.matchSpeed(choice,index,smart.tempo.ratio);
      $("rtTempoLabel").hidden = !adjusted;
      if (!adjusted) tempo.checked = false;
      if (adjusted) $("rtTempoText").textContent = "Match tempo · " + M.speedOf(adjusted.clips[index+1]).toFixed(3) + "× · " + fmt(outputLength(adjusted.mix),2);
      draft = structuredClone(tempo.checked ? adjusted : choice);
      draft.mix.match = match;
      base = {p:{...piece()}, c:{...incoming()}};
      fixed.checked = false;
      $("rtAnchor").textContent = fmt(hit(),2);
      syncStyle();
      changed(); message(""); describe(); duration(); draw();
      if (playing) listen(side);
    }
    function syncStyle() {
      style = kind(draft.gaps[index]);
      const v = Math.abs(draft.gaps[index]) || 1;
      if (![...seconds.options].some((o) => +o.value === v)) seconds.add(new Option(secs(v), v));
      seconds.value = String(v);
    }
    suggestion.onchange = tempo.onchange = compare;
    $("rtSmart").onclick = async () => {
      clearSmart();
      const id = generation, p = piece(), c = incoming(), note = $("rtSmartNote");
      $("rtSmart").disabled = true;
      note.hidden = false; note.textContent = "Comparing nearby cuts…";
      try {
        const [x,y] = await Promise.all([hears(X.recs.get(p.rec),p.b-15,p.b+15).wait, hears(X.recs.get(c.rec),c.a-15,c.a+15).wait]);
        if (generation !== id) return;
        const left = bounds(p), right = bounds(c);
        smart = F.suggestions(draft,index,x,y,left,right,[quiet(p,p.b,left),quiet(c,c.a,right)]);
        suggestion.replaceChildren(...smart.choices.map((q,k) => new Option(q.label + " · " + fmt(outputLength(q.draft.mix),2),k)));
        tempo.checked = false; suggestion.hidden = false; suggestion.selectedIndex = smart.choices.length > 1 ? 1 : 0;
        const info = smart.bpmA && smart.bpmB ? Math.round(smart.bpmA) + " → " + Math.round(smart.bpmB) + " BPM" +
          (smart.tempo?.scale === 2 ? " (double time)" : smart.tempo?.scale === .5 ? " (half time)" : "") :
          "Beat uncertain · compare by ear";
        note.textContent = info + ". Previews are level matched. Use Match volume to keep it in the mix.";
        compare();
      } catch (e) {
        if (generation === id) { note.textContent = "No safe suggestions here. Use the manual controls."; smart = null; }
      } finally { if (generation === id) $("rtSmart").disabled = false; }
    };
    $("rtMatch").onchange = () => {
      draft.mix.match = $("rtMatch").checked; changed();
      if (P.plan) listen(solo);
    };
    function fields() {
      const p = piece(), range = bounds(p);
      $("rtIn").value = fmt(p.a - range.a);
      $("rtOut").value = fmt(p.b - range.a);
    }
    function trim(a, b) {
      const p = piece(), range = bounds(p);
      halt();
      if (!Number.isFinite(a + b) || a < range.a || b > range.b + 0.00051 || (Math.min(b, range.b) - a) / M.speedOf(p) < M.SHORT) {
        message("Enter a start and a later end within " + fmt(range.b - range.a) + ". Keep at least 0.05 s.", true);
        return;
      }
      p.a = a; p.b = Math.min(b, range.b);
      const reduced = M.arrange(draft);
      changed(); message(reduced ? "Crossfade shortened to fit this section." : "");
      fields(); duration(); draw();
    }
    function readTime(input, start) {
      const v = input.value.trim();
      return /^(?:\d+:){0,2}\d+(?:[.,]\d+)?$/.test(v) ? start + A.parseTime(v) : NaN;
    }
    function readTimes() {
      const start = bounds(piece()).a;
      trim(readTime($("rtIn"),start), readTime($("rtOut"),start));
    }
    for (const id of ["rtIn","rtOut"]) {
      $(id).onchange = readTimes;
      $(id).onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $(id).blur(); } };
    }
    $("rtFull").onclick = () => { const r = bounds(piece()); trim(r.a, r.b); };
    $("rtMark").onclick = () => trim(highlight.a, highlight.b);
    function here(e) {
      const r = wave.getBoundingClientRect(), { a, b } = bounds(piece());
      return a + (b - a) * clamp((e.clientX - r.left) / r.width, 0, 1);
    }
    wave.onpointerdown = (e) => {
      if (join || e.button !== 0 || !e.isPrimary) return;
      halt(); wave.setPointerCapture(e.pointerId);
      const p = piece(), r = bounds(p), t = here(e);
      const near = (v) => Math.abs(t-v) * wave.clientWidth / (r.b - r.a) <= 7;
      const anchor = near(p.a) ? p.b : near(p.b) ? p.a : t;
      drag = { a: anchor, b: t, x: e.clientX };
    };
    wave.onpointermove = (e) => {
      if (drag) { drag.b = here(e); draw(); }
      else if (!join) {
        const p = piece(), r = bounds(p), t = here(e);
        wave.style.cursor = Math.min(Math.abs(p.a-t), Math.abs(p.b-t)) * wave.clientWidth / (r.b-r.a) <= 7 ? "ew-resize" : "";
      }
    };
    wave.onpointerup = (e) => {
      if (!drag) return;
      const { a, x } = drag, b = here(e);
      drag = null;
      if (Math.abs(e.clientX - x) > 2) trim(Math.min(a,b), Math.max(a,b));
      draw();
    };
    wave.onpointercancel = () => { drag = null; draw(); };
    // Two independent recording windows, with the same draft as the overlap view.
    const sides = [0,1].map((i) => {
      const el = $("rtSide").content.firstElementChild.cloneNode(true);
      const q = (sel) => el.querySelector(sel), title = i ? "B" : "A";
      const s = { i, el, name: q("b"), canvas: q("canvas"), cursor: q(".rt-display span"),
        time: q("input[type=text]"), gain: q("input[type=range]"), level: q("output"),
        listen: q(".rt-solo"), label: i ? "First 5 s" : "Last 5 s", clip: i ? incoming : piece };
      const edge = i ? "Entry" : "Exit";
      q(".rt-edge span").textContent = edge;
      el.setAttribute("aria-label", "Song " + title);
      s.time.setAttribute("aria-label", edge + " in song " + title);
      s.gain.setAttribute("aria-label", "Song " + title + " level in decibels");
      s.listen.title = (i ? "Play the first" : "Play the last") + " five seconds of " + title + " alone, or the whole excerpt if shorter";
      s.listen.onclick = () => P.plan && solo === i ? halt() : listen(i);
      s.time.onchange = () => setEdge(s, readTime(s.time,bounds(s.clip()).a));
      s.time.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); s.time.blur(); } };
      s.arrows = [...el.querySelectorAll(".rt-edge button")];
      s.arrows.forEach((b,k) => {
        b.title = "Move " + title + " " + edge.toLowerCase() + (k ? " later" : " earlier");
        b.setAttribute("aria-label", b.title);
        b.onclick = () => {
          const c = s.clip(), t = F.stepEdge(c,i,k ? 1 : -1,step.value,X.recs.get(c.rec).beats);
          if (t == null) { message("No nearby beat in that direction. Try a millisecond nudge instead.",invalid); return; }
          setEdge(s,t);
        };
      });
      s.gain.oninput = () => {
        const c = s.clip();
        c.fx = {...c.fx, gain: +s.gain.value};
        clearSmart(); changed(); describe(); levelText(s);
        clearTimeout(gainTimer);
        if (P.plan) gainTimer = setTimeout(() => { if (P.plan) listen(solo); }, 120);
      };
      s.gain.ondblclick = () => { s.gain.value = 0; s.gain.oninput(); };
      const position = (e) => {
        const r = s.canvas.getBoundingClientRect();
        return s.a + (s.b-s.a)*clamp((e.clientX-r.left)/r.width,0,1);
      };
      s.canvas.title = "Click or drag to set the " + edge.toLowerCase() + " point";
      s.canvas.onpointerdown = (e) => {
        if (e.button !== 0 || !e.isPrimary || fixed.checked) return;
        s.canvas.setPointerCapture(e.pointerId);
        s.canvas.onpointermove(e);
      };
      s.canvas.onpointermove = (e) => {
        if (!s.canvas.hasPointerCapture(e.pointerId)) return;
        const t = position(e);
        s.time.value = fmt(t-bounds(s.clip()).a);
        paintSide(s,t);
      };
      s.canvas.onpointerup = (e) => {
        if (s.canvas.hasPointerCapture(e.pointerId)) setEdge(s,position(e));
      };
      s.canvas.onpointercancel = () => draw();
      pair.append(el);
      return s;
    });
    function levelText(s) {
      const gain = s.clip().fx?.gain || 0;
      s.level.textContent = (gain > 0 ? "+" : "") + gain + " dB";
    }
    function setEdge(s,t) {
      if (fixed.checked) return;
      try {
        draft = F.editEdge(draft,index,s.i,t,bounds(s.clip()));
      } catch (e) {
        message(e.message,invalid); draw(); return;
      }
      clearSmart();
      base = { p: {...piece()}, c: {...incoming()} };
      $("rtAnchor").textContent = fmt(hit(),2);
      // A failed length change leaves its requested style selected. A manual
      // cut edits the last valid arrangement, so restore its actual overlap.
      syncStyle();
      changed(); message(""); describe(); duration(); draw();
      if (P.plan) listen(solo);
    }
    function showView() {
      $("rtViews").hidden = !join;
      $("rtTitle").hidden = join && splitView;
      wave.parentElement.hidden = join && splitView;
      pair.hidden = !join || !splitView;
      $("rtStepLabel").hidden = pair.hidden;
      for (const id of ["rtPairView","rtMixView"]) {
        const active = (id === "rtPairView") === splitView;
        $(id).classList.toggle("on",active);
        $(id).setAttribute("aria-pressed",active);
      }
      draw();
    }
    $("rtPairView").onclick = () => { splitView = true; showView(); };
    $("rtMixView").onclick = () => { if (solo != null) halt(); splitView = false; showView(); };

    function updateSide(s) {
      const c = s.clip(), range = bounds(c), t = s.i ? c.a : c.b;
      const span = Math.min(range.b-range.a, 8*M.speedOf(c));
      s.a = clamp(t-span*(s.i ? .25 : .75), range.a, range.b-span);
      s.b = s.a+span;
      s.name.textContent = (s.i ? "B · " : "A · ") + nameOf(c);
      s.name.title = nameOf(c);
      s.time.value = fmt(t-range.a);
      s.time.disabled = fixed.checked;
      for (const button of s.arrows) button.disabled = fixed.checked;
      s.canvas.setAttribute("aria-disabled",fixed.checked);
      s.canvas.setAttribute("aria-label", s.name.textContent + ", " + fmt(s.a-range.a) + " to " + fmt(s.b-range.a));
      const gain = c.fx?.gain || 0;
      s.gain.min = Math.min(-24,gain);
      s.gain.max = Math.max(12,gain);
      s.gain.value = gain;
      levelText(s);
      paintSide(s,t);
      const h = hears(X.recs.get(c.rec),s.a,s.b);
      if (!h.res && s.hearing !== h) {
        s.hearing = h;
        h.wait.then(() => {
          if (draft && !pair.hidden && s.clip() === c) paintSide(s,s.i ? c.a : c.b);
        }).catch(() => {});
      }
    }
    function paintSide(s,t) {
      const canvas = s.canvas, w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      const c = s.clip(), rec = X.recs.get(c.rec), colors = A.colours();
      const col = colors.pal[(itemOf(c)?.col || 0) % 8], scale = devicePixelRatio || 1;
      canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
      const ctx = canvas.getContext("2d"), data = A.columns(s.a,s.b,w,rec);
      const xAt = (time) => w*(time-s.a)/(s.b-s.a);
      const left = xAt(s.i ? t : c.a), right = xAt(s.i ? c.b : t);
      ctx.scale(scale,scale);
      ctx.fillStyle = A.rgba(col,.16); ctx.fillRect(left,0,right-left,h);
      ctx.fillStyle = col;
      for (let x=0;x<w;x++) {
        if (!data.has[x]) continue;
        ctx.globalAlpha = x >= left && x < right ? 1 : .24;
        const peak = Math.min(1,Math.max(-data.mn[x],data.mx[x]))*(h/2-3);
        ctx.fillRect(x,h/2-peak,1,Math.max(1,2*peak));
      }
      ctx.globalAlpha = .6; ctx.fillStyle = colors.ink;
      const beats = rec.beats, first = M.nearest(beats,s.a);
      for (let k=first;k>=0 && k<beats.length && beats[k]<=s.b;k++) ctx.fillRect(xAt(beats[k]),0,1,7);
      ctx.globalAlpha = 1;
      const x = clamp(xAt(t)-1,0,w-2);
      ctx.fillRect(x,0,2,h); ctx.fillRect(x-3,0,8,5);
    }
    new ResizeObserver(() => { if (!pair.hidden) draw(); }).observe(pair);

    // Preview the whole blend or pause with three seconds of context each side.
    function windowOf() {
      const p = piece();
      return join ? { at: Math.max(0, Math.min(M.endOf(p), incoming().at) - 3), to: Math.min(M.lengthOf(draft.mix), hit() + 3) }
        : { at: p.at, to: M.endOf(p) };
    }
    function draw() {
      if (!draft || !dialog.open) return;
      if (!pair.hidden) { sides.forEach(updateSide); return; }
      const w = wave.clientWidth, h = wave.clientHeight;
      if (!w || !h) return;
      const ctx = wave.getContext("2d"), colors = A.colours(), scale = devicePixelRatio || 1;
      wave.width = Math.round(w * scale); wave.height = Math.round(h * scale);
      ctx.scale(scale, scale);
      const p = piece(), span = windowOf(), r = bounds(p);
      const px = join ? (t) => w * (t - span.at) / (span.to - span.at) : (t) => w * (t - r.a) / (r.b - r.a);
      const bar = (x) => { ctx.fillStyle = colors.ink; ctx.fillRect(clamp(x - 1, 0, w - 2), 0, 2, h); };
      function lane(c, y, height) {
        const rec = X.recs.get(c.rec), it = itemOf(c), col = colors.pal[(it?.col || 0) % 8];
        const a = join ? M.toRec(c, span.at) : r.a, b = join ? M.toRec(c, span.to) : r.b;
        const left = join ? px(c.at) : px(drag ? Math.min(drag.a, drag.b) : p.a);
        const right = join ? px(M.endOf(c)) : px(drag ? Math.max(drag.a, drag.b) : p.b);
        ctx.fillStyle = A.rgba(col, 0.17); ctx.fillRect(left, y, right - left, height);
        const d = A.columns(a, b, w, rec);
        ctx.fillStyle = col;
        for (let x = 0; x < w; x++) {
          if (!d.has[x]) continue;
          const selected = x >= left && x < right;
          if (join && !selected) continue;
          ctx.globalAlpha = selected ? 1 : 0.25;
          let amp = 1;
          if (join && draft.gaps[index] < 0) {
            const u = clamp((x - px(incoming().at)) / (px(M.endOf(p)) - px(incoming().at)), 0, 1);
            amp = Math.sin((p === c ? 1 - u : u) * Math.PI / 2);
          }
          const m = height / 2, peak = Math.min(m - 1, Math.max(-d.mn[x],d.mx[x]) * (m - 1) * amp);
          ctx.fillRect(x, y + m - peak, 1, Math.max(1, 2 * peak));
        }
        ctx.globalAlpha = 1;
        if (!join) { bar(left); bar(right); }
      }
      if (join) {
        lane(p, 0, h / 2 - 1); lane(incoming(), h / 2 + 1, h / 2 - 1); bar(px(hit()));
        wave.setAttribute("aria-label", caption(draft.gaps[index]) + ", hit at " + fmt(hit()));
      } else {
        lane(p, 0, h);
        wave.setAttribute("aria-label", "Excerpt from " + fmt(p.a - r.a) + " to " + fmt(p.b - r.a));
      }
    }
    new ResizeObserver(draw).observe(wave);
    function follow() {
      if (!P.plan) { halt(); return; }
      const current = S.playhead + (solo == null ? 0 : sides[solo].clip().at);
      if (!pair.hidden) {
        for (const s of sides) {
          const c = s.clip(), t = M.toRec(c,current);
          s.cursor.hidden = !isFinite(P.t0) || (solo != null && solo !== s.i) ||
            t < Math.max(c.a,s.a) || t > Math.min(c.b,s.b);
          s.cursor.style.left = clamp((t-s.a)/(s.b-s.a)*100,0,100) + "%";
        }
      } else {
        const p = piece(), r = bounds(p), { at, to } = windowOf();
        const u = join ? (current - at) / (to - at) : (M.toRec(p, current) - r.a) / (r.b - r.a);
        $("rtCursor").hidden = !isFinite(P.t0);
        $("rtCursor").style.left = clamp(u * 100, 0, 100) + "%";
      }
      $("rtTime").textContent = isFinite(P.t0) ? fmt(current, 2) : "Preparing…";
      frame = requestAnimationFrame(follow);
    }
    function listen(side = null) {
      halt();
      if (invalid) return;
      solo = side;
      const mix = smart ? {...draft.mix, match:true} : draft.mix;
      const preview = solo == null ? { mix, ...windowOf() } : F.solo(mix,sides[solo].clip(),solo);
      const { at, to } = preview, make = () => {
        const result=job(false,preview.mix), focus=$("rtFocus").value;
        if(join && focus) {
          // This mask is attached to this playback job only, never to a clip.
          for(const p of result.parts)p.chain={...p.chain,focus};
          result.jb.plain=false;result.jb.limit=true;
        }
        return result;
      };
      if (loop.checked) A.startLoop({ make, at, to });
      else A.playJob(make, { at, to });
      if (solo == null) play.textContent = "Stop preview";
      else {
        sides[solo].listen.textContent = "Stop";
        sides[solo].listen.setAttribute("aria-pressed",true);
      }
      follow();
    }
    play.onclick = () => P.plan && solo == null ? halt() : listen();
    loop.onchange = () => { if (P.plan) listen(solo); };
    $("rtFocus").onchange = () => { if (P.plan) listen(solo); };

    function load(options = {}) {
      const all = track.value === "all", selected = track.value === "selected", id = all || selected ? scope : +track.value;
      let next;
      try { next = M.sequence(X.mix, id, all || selected, selected ? X.sel : null); }
      catch (e) {
        track.value = String(scope);
        if (!draft) load();
        message(e.message, invalid); return;
      }
      if (!M.audible(next.mix).has(id) || next.clips.some((c) => !ready(c.rec))) {
        track.value = String(scope);
        if (!draft) load();
        message("Restore missing audio and make the track audible before merging.", invalid);
        return;
      }
      draft = next;
      $("rtApply").textContent = all ? "Combine all tracks" : selected ? "Arrange selection" : "Apply to mix";
      $("rtMatch").checked = draft.mix.match;
      if (options.append != null || !draft.clips.length) {
        const it = X.mix.bin.find((i) => i.id === options.append) || X.mix.bin.find((i) => ready(i.rec));
        $("rtSource").value = String(it.id); append(it); return;
      }
      const marked = draft.clips.findIndex((c) => c.id === highlight?.id);
      const k = draft.clips.findIndex((c) => options.near ? c.id === options.near.id : X.sel.has(c.id));
      const at = k > 0 ? k - 1 : 0;
      const after = draft.clips.findIndex((c) => c.id === options.after);
      if (after >= 0 && after + 1 < draft.clips.length) choose(after,true);
      else if (options.near && k >= 0 && draft.clips.length > 1) {
        const c = draft.clips[k], after = k === 0 || (draft.clips[k+1] && options.near.t > (c.at + M.endOf(c)) / 2);
        choose(after ? k : k - 1, true);
      }
      else if (marked >= 0 && !selected) choose(marked, false);
      else if(options.cut) choose(Math.max(0,k),false);
      else choose(at, draft.clips.length > 1);
      if (selected) {
        message("Only the selected pieces move to a new track. The first stays at its original time.");
      } else if (all) {
        message("Apply will put all layers end to end on " + X.mix.tracks.find((t) => t.id === scope).name + ". Cancel keeps the layers.");
      } else if (draft.clips.length === 1 && !cutView()) {
        message(track.hidden ? "One piece so far. Use Add files in Edit & mix to bring in the next song." : "One piece here. Choose All tracks in sequence to combine layers.");
      }
    }
    const cutView=()=>dialog.classList.contains("cut-view");
    function layout(cut,arrange){
      dialog.classList.toggle("cut-view",cut);
      $("rtSoloControls").hidden=!cut;
      $("routineTitle").textContent=cut?"Cut a clip":arrange?"Arrange routine":"Merge songs";
    }
    $("rtSoloPiece").onchange=()=>choose(+$("rtSoloPiece").value,false);
    $("rtOrderView").onclick=()=>{layout(false,true);choose(index,false);};
    track.onchange = () => load({cut:cutView()});
    return function openRoutine(warning, options = {}) {
      if (dialog.open || !X.mix.bin.length) return;
      const sources = X.mix.bin.filter((it) => ready(it.rec));
      if (!sources.length) { A.status("Restore missing audio before merging.", "warn"); return; }
      $("rtSource").replaceChildren(...sources.map((it) => new Option(it.name,it.id)));
      const tracks = X.mix.clips.length ? X.mix.tracks.filter((t) => X.mix.clips.some((c) => c.track === t.id)) : [X.mix.tracks[0]];
      const available = tracks.filter((t) => M.audible(X.mix).has(t.id) && M.on(X.mix,t.id).every((c) => ready(c.rec)));
      if (!available.length) { A.status("Restore missing audio and make a track audible before merging.", "warn"); return; }
      const mark = X.mark;
      const marked = mark && M.on(X.mix, mark.track).filter((c) => mark.t0 >= c.at && mark.t1 <= M.endOf(c));
      const c = marked?.length === 1 && marked[0];
      highlight = c ? { id: c.id, a: M.toRec(c, mark.t0), b: M.toRec(c, mark.t1) } : null;
      const music = available.find((t) => !t.effects);
      const current = available.find((t) => t.id === X.track);
      const target = options.track ?? (options.near ? M.get(X.mix, options.near.id).track : c ? c.track : current?.effects ? music?.id : X.track);
      scope = (available.find((t) => t.id === target) || available[0]).id;
      if ((options.near || options.after) && scope !== target) { A.status("Restore missing audio or unmute this track first.", "warn"); return; }
      original = snapshot(); draft = null;
      view = { ...S.view, at: S.playhead, before: P.before };
      A.stopPlay(); A.setBefore(false);
      track.replaceChildren(...tracks.map((t) => new Option(t.name + " · " + A.plural(M.on(X.mix, t.id).length, "piece", "pieces"), t.id)));
      layout(!!options.focus,!!options.arrange);
      if (!options.focus && tracks.length > 1) track.add(new Option("All tracks in sequence", "all"));
      if (!options.focus && X.sel.size > 1) track.add(new Option("Selected pieces only", "selected"));
      track.value = options.selected ? "selected" : String(scope); track.hidden = track.options.length === 1;
      track.disabled = false; track.title = "Arrange one track or combine layers";
      loop.checked = false;
      $("rtFocus").value="";
      dialog.showModal();
      load(options);
      if (warning) message(warning);
    };
  };
})(window);
