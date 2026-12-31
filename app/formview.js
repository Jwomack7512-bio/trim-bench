/* Project cues, rehearsal and finishing controls for Edit & mix. */
(function (root) {
  "use strict";
  root.TBFormView = function (A, { X, edit, snapshot, job, need, outputLength, read, ready, takeIn, addItem, arrived, select }) {
    const { $, S, P, fmt, status } = A, M = root.TBMix, F = root.TBForms, SR = M.SR;
    const dlg = $("dlgForm"), pages = [...dlg.querySelectorAll("[data-form]")];
    let saved, token = 0, tick = 0, sound, anchor, page = "formCues";
    const cues = () => (X.mix.cues || []).slice().sort((a,b) => a.at-b.at);
    const overTime = () => !!X.mix.target && outputLength() > X.mix.target + 1/SR;
    function message(text = "", error = false) {
      $("formMsg").textContent = text; $("formMsg").classList.toggle("warn",error);
    }
    function clock() {
      const duration = outputLength(), diff = (X.mix.target || 0) - duration;
      const label = fmt(Math.abs(diff),2) + (overTime() ? " over" : " left");
      $("mixClock").hidden = !X.mix.target;
      $("mixClock").textContent = label;
      $("mixClock").classList.toggle("over", overTime());
      $("formClock").textContent = fmt(duration,2) + (X.mix.target ? " / " + fmt(X.mix.target,2) + " · " + label : "");
      $("formClock").classList.toggle("over",overTime());
      const empty = !X.mix.clips.length;
      $("mixForm").disabled = !X.mix.bin.length;
      $("mixCue").disabled = empty;
      for(const id of ["flowCut","flowEffects","flowPractice","flowExport"]) $(id).disabled = empty;
      $("flowArrange").disabled = !X.mix.bin.length;
      for(const b of pages) b.disabled = empty && b.dataset.form !== "formMap";
    }
    function drawCues(ctx,w,h) {
      if (!X.mix.cues?.length) return;
      const C = A.colours();
      ctx.save();
      ctx.font = "bold 11px " + C.font; ctx.textAlign = "left"; ctx.textBaseline = "middle";
      const right = [-Infinity,-Infinity,-Infinity];
      for (const q of cues()) {
        const x = Math.round(A.tToX(M.cueTime(X.mix,q) ?? q.at));
        if (x < 0 || x >= w) continue;
        const col = q.locked ? C.sel : C.accent;
        ctx.fillStyle = col; ctx.fillRect(x,0,1.5,h);
        const label = (q.locked ? "◆ " : "") + q.label, width = Math.min(145,ctx.measureText(label).width + 10);
        const left = Math.min(w-width,x+2), row = right.findIndex((end) => left >= end);
        if (row < 0) continue;
        right[row] = left + width + 2;
        const y = 18 + row*19;
        ctx.fillStyle = C.panel; ctx.fillRect(left,y,width,17); ctx.fillStyle = col;
        ctx.fillText(label,left+5,y+8,width-10);
      }
      ctx.restore();
    }
    // Metadata does not alter sound. Marking a move during playback must not
    // restart an audio job or break the rhythm.
    function metadata(fn) {
      const before = snapshot();
      fn();
      if (before === snapshot()) return;
      A.record(before); A.changed();
      if (dlg.open) render();
    }
    function add(label,at,mode,count = false) {
      let q;
      metadata(() => { q = M.addCue(X.mix,label,at,mode,X.sel,count); });
      return q;
    }
    function drop() {
      if (!X.mix.clips.length) return;
      const at = Math.min(S.playhead, M.lengthOf(X.mix));
      const q = add("Cue " + (cues().length+1),at,M.cueClip(X.mix,at,X.sel) ? "music" : "time");
      status(q.label + " at " + fmt(at) + ". Name it or lock the hit in Form tools.");
    }
    $("mixCue").onclick = drop;
    function time(id) {
      const s = $(id).value.trim();
      return /^(?:\d+:){0,2}\d+(?:[.,]\d+)?$/.test(s) && !s.split(":").slice(1).some((p) => Number(p.replace(",","."))>=60) ? A.parseTime(s) : NaN;
    }
    $("formSet").onclick = () => {
      const target = $("formTarget").value.trim() ? time("formTarget") : 0;
      if (!Number.isFinite(target)) return message("Enter a duration such as 1:30, or clear the field.",true);
      metadata(() => {
        Object.assign(X.mix,{ target, warnTime:$("formWarn").checked, counts:$("formCounts").checked });
      });
      message(target ? "Routine target saved." : "Clock settings saved without a target.");
    };
    $("cueAdd").onclick = () => {
      const at = time("cueAt");
      if (!(at >= 0 && at <= M.lengthOf(X.mix)+.0005)) return message("Set a time inside the routine.",true);
      const q = add($("cueName").value.trim() || "Cue " + (cues().length+1), Math.min(at,M.lengthOf(X.mix)), $("cueMode").value, $("cueCount").checked);
      if (!q) return message("No audible clip here. Select Fixed time for a cue in silence.",true);
      $("cueName").value = ""; $("cueCount").checked = false;
      message("Added " + q.label + (q.clip ? " on " + X.mix.bin.find((i) => i.id === M.get(X.mix,q.clip).item)?.name : "") + ".");
    };
    function button(text, title, action) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "tbtn sm"; b.title = title; b.textContent = text; b.onclick = action;
      return b;
    }
    function list() {
      const box = $("cueList"); box.replaceChildren();
      for (const q of cues()) {
        const row = document.createElement("div"), name = document.createElement("input");
        row.className = "cue";
        const jump = button("Go", "Go to cue", () => { close(q.at); A.reveal(q.at,q.at+.1); });
        jump.className = "linkbtn";
        const pos=document.createElement("input");
        pos.type="text"; pos.className="cue-position";pos.value=fmt(q.at); pos.disabled=!!q.locked;
        pos.setAttribute("aria-label","Time for "+q.label);
        pos.onkeydown=e=>{if(e.key==="Enter")pos.blur();};
        pos.onchange=()=>{
          const s=pos.value.trim(),t=/^(?:\d+:){0,2}\d+(?:[.,]\d+)?$/.test(s)?A.parseTime(s):NaN;
          const c=q.clip && M.cueClip(X.mix,t,X.sel);
          if(q.locked || !(t>=0 && t<=M.lengthOf(X.mix)+.00051) || (q.clip && !c)){
            pos.value=fmt(q.at);return message("Choose an available time inside the routine.",true);
          }
          metadata(()=>{
            q.at=Math.min(M.lengthOf(X.mix),t);
            if(c){q.clip=c.id;q.point=M.toRec(c,q.at);}
          });
          message("Moved “"+q.label+"” to "+fmt(q.at)+".");
        };
        name.type = "text"; name.value = q.label; name.maxLength = 60; name.setAttribute("aria-label","Cue name at " + fmt(q.at));
        name.onchange = () => {
          const value = name.value.trim() || q.label;
          const before = snapshot(); q.label = name.value = value;
          if (before !== snapshot()) { A.record(before); A.changed(); refreshOptions(); }
        };
        const lock = button(q.locked ? "Unlock" : "Lock hit",q.clip ? "Protect this musical hit" : "Attach to the music here and lock",() => {
          const c = q.clip ? M.get(X.mix,q.clip) : M.cueClip(X.mix,q.at,X.sel);
          if (!c) return message("A hit needs a piece of music at that time.",true);
          metadata(() => { q.point = M.toRec(c,q.at); q.clip = c.id; q.locked = !q.locked; });
          message(q.locked ? "Timing locked. Unlock before moving this hit." : "This cue can follow the music again.");
        });
        lock.classList.toggle("locked", !!q.locked);
        const mode = button(q.clip ? "Music" : "Time","Switch between following music and fixed time",() => {
          const c = M.cueClip(X.mix,q.at,X.sel);
          if (!q.clip && !c) return message("No music at this time.",true);
          metadata(() => {
            if (q.clip) { delete q.clip; delete q.point; }
            else { q.clip = c.id; q.point = M.toRec(c,q.at); }
          });
        });
        mode.disabled = !!q.locked;
        const count = button("Count 1","Restart eight-count here",() => metadata(() => { q.count = !q.count; }));
        count.setAttribute("aria-pressed",!!q.count);
        const del = button("×","Delete cue",() => metadata(() => { X.mix.cues = X.mix.cues.filter((x) => x !== q); }));
        del.disabled = !!q.locked; del.setAttribute("aria-label","Delete " + q.label);
        row.append(jump,pos,name,mode,lock,count,del); box.append(row);
      }
    }
    function replace(id, options) {
      const el = $(id), was = el.value;
      el.replaceChildren(...options.map(([title,v]) => new Option(title,v)));
      if ([...el.options].some((o) => o.value === was)) el.value = was;
    }
    function refreshOptions() {
      const points = cues().map((q) => [q.label + " · " + fmt(q.at,2),q.at]);
      const head = ["Playhead · " + fmt(anchor,2), anchor];
      replace("prStart",[["Start",0],head,...points]);
      replace("prEnd",[["End",outputLength()],head,...points]);
      replace("fxAt",[head,...points,["Start",0],["End",outputLength()]]);
      replace("fxChoice",[["Impact","impact"],["Drum hit","drum"],["Riser","rise"],["Sweep","sweep"],
        ["Sword swing","sword"],["Cinematic boom","boom"],["Thunder","thunder"],["Whoosh","whoosh"],
        ...X.mix.bin.filter((i) => ready(i.rec) && !i.parts).map((i) => ["Library · " + i.name, i.id])]);
    }
    function render(resetClock = false) {
      clock(); list(); refreshOptions();
      $("formUndo").disabled = $("btnUndo").disabled;
      if (resetClock) {
        $("formTarget").value = X.mix.target ? fmt(X.mix.target,3).replace(/\.?0+$/,"") : "";
        $("formWarn").checked = X.mix.warnTime !== false;
        $("formCounts").checked = !!X.mix.counts;
      }
      endInfo();
      if (dlg.open) studio.refresh(page,resetClock);
    }
    function stop() {
      token++;
      studio.stop();
      cancelAnimationFrame(tick);
      if (sound) { sound.onended = null; sound.stop(); sound.disconnect(); sound = null; }
      A.stopPlay();
      $("prPlay").textContent = "Start practice";
      $("endTry").textContent = "Play ending";
      $("fxTry").textContent = "Listen";
      $("formScan").textContent = "Check peaks";
      $("prTime").textContent = "";
      $("fxAdd").disabled = $("endApply").disabled = false;
    }
    function tab(id) {
      stop(); message(); page = id;
      for (const b of pages) {
        $(b.dataset.form).hidden = b.dataset.form !== id;
        b.classList.toggle("on",b.dataset.form === id);
        b.setAttribute("aria-pressed", b.dataset.form === id);
      }
      if(dlg.open) studio.enter(id);
    }
    for (const b of pages) b.onclick = () => tab(b.dataset.form);
    function open(id = page) {
      if(!X.mix.clips.length) id = "formMap";
      anchor = S.playhead;
      saved = { ...S.view, before:P.before };
      A.setBefore(false); tab(id);
      $("cueAt").value = fmt(anchor);
      render(true); dlg.showModal();
      pages.find(b=>b.dataset.form===page).focus({preventScroll:true});
      studio.enter(id);
      $("fxAt").selectedIndex = 0;
    }
    $("mixForm").onclick = () => open();
    $("flowEffects").onclick = () => open("formFinish");
    $("flowPractice").onclick = () => open("formPractice");
    $("flowExport").onclick = () => open("formStage");
    function close(t) {
      stop(); studio.leave(); A.setBefore(saved.before);
      dlg.close(); A.setView(saved.t0,saved.t1); A.seek(Math.min(t ?? anchor,M.lengthOf(X.mix)));
    }
    $("formDone").onclick = () => close();
    dlg.oncancel = (e) => { e.preventDefault(); close(); };
    $("formUndo").onclick = () => {
      stop(); A.undo(); message("Undone.");
      if (!X.mix.clips.length && (page!=="formMap" || !X.mix.bin.length)) close(); else render(true);
    };

    // Practice and audition use the playback engine, never the export plan.
    function follow(id) {
      if (id !== token) return;
      if (!P.plan) { stop(); return; }
      $("prTime").textContent = isFinite(P.t0) ? fmt(S.playhead,2) : "Preparing…";
      tick = requestAnimationFrame(() => follow(id));
    }
    function playBuffer(data,done) {
      const ctx = A.audioCtx(), buf = ctx.createBuffer(data.channels.length,data.length,SR);
      data.channels.forEach((ch,i) => buf.copyToChannel(ch,i));
      sound = ctx.createBufferSource();
      sound.buffer = buf; sound.connect(ctx.destination);
      sound.onended = () => { sound.disconnect(); sound = null; done(); };
      sound.start();
    }
    $("prPlay").onclick = () => {
      if (P.plan || sound) { stop(); return; }
      stop(); message();
      const from = +$("prStart").value, end = +$("prEnd").value, rate = +$("prSpeed").value;
      if (end - from < .05 || end > outputLength()+.001) return message("Choose an end after the start within the audible mix.",true);
      const id = token, at = Math.max(0,from - +$("prLead").value)/rate, to = end/rate;
      const mix = F.practice(X.mix,rate), make = () => ({...job(false,mix),rate});
      const begin = () => {
        if (id !== token) return;
        if ($("prLoop").checked) A.startLoop({make,at,to}); else A.playJob(make,{at,to});
        follow(id);
      };
      $("prPlay").textContent = "Stop practice";
      const n = +$("prClicks").value;
      if (!n) return begin();
      const c = M.cueClip(X.mix,at*rate,X.sel);
      const bpm = c && F.pulse(X.recs.get(c.rec)?.beats || [],M.toRec(c,at*rate),c.of)*M.speedOf(c);
      const step = Math.round(SR*60/((bpm||120)*rate));
      const clicks = new Float32Array(n*step);
      for (let k=0;k<n;k++) for (let j=0;j<2400;j++) clicks[k*step+j] = .18*Math.sin(j*(k ? .12 : .17))*Math.exp(-j/410);
      $("prTime").textContent = "Counting in · " + Math.round((bpm||120)*rate) + " BPM";
      playBuffer({length:clicks.length,channels:[clicks]}, begin);
    };
    for (const el of $("formPractice").querySelectorAll("select,input")) el.onchange = stop;
    // Synthesized sounds become ordinary local WAV sources on import.
    async function makeSource(data,title) {
      const blob = root.TBEncode.wav(data);
      const buf = {...data, chans:data.channels, numberOfChannels:data.channels.length, duration:data.length/SR, getChannelData:(i) => data.channels[i]};
      const name = title + (title === "Held tail" ? "-" + Date.now() : "") + ".wav";
      const {rec} = await takeIn(buf,{kind:"file", name, title, fileSize:blob.size},{blob});
      return rec;
    }
    function params() {
      const gain = $("fxGain").valueAsNumber, fade = $("fxFade").valueAsNumber;
      if (!(gain >= -36 && gain <= 12 && fade >= 0 && fade <= 5)) throw Error("Use −36 to +12 dB and 0 to 5 seconds of fade.");
      return {gain,fade};
    }
    const libraryItem = () => X.mix.bin.find((it) => it.id === +$("fxChoice").value);
    async function insert(data,title,at,id,it = null,gain = 0,fade = 0,target = null) {
      if (at < 0) throw Error("Choose a later hit so the whole riser fits.");
      if (X.mix.tracks.some((t) => t.solo)) throw Error("Turn off Solo to add an audible effect.");
      const rec = it ? X.recs.get(it.rec) : await makeSource(data,title);
      if (id !== token || !dlg.open) return;
      const a = it ? it.a : 0, b = it ? it.b : rec.dur;
      let clip;
      edit(() => {
        if (target!=null) X.mix.target=target;
        it ||= addItem({ rec:rec.id, name:title, a, b });
        let t = X.mix.tracks.find((t) => t.effects && !t.mute && !t.gain && M.fits(X.mix,t.id,at,b-a,[],true));
        if (!t) { t = M.addTrack(X.mix,"Effects"); t.effects = true; }
        clip = M.put(X.mix,{track:t.id, rec:it.rec, item:it.id, at, a,b, effect:true, fx:{gain,fi:.002,fo:Math.min(fade,b-a)}});
        X.track = t.id; select([clip.id]);
      });
      arrived([clip], false); render();
      $("formUndo").disabled = false;
      message(title + " added at " + fmt(at,2) + ". Use Sound to adjust its gain and fades.");
    }
    async function action(fn) {
      stop(); message();
      const id = token;
      $("fxAdd").disabled = $("endApply").disabled = true;
      try { await fn(id); }
      catch (e) { if (token === id) { stop(); message(e.message,true); } }
      finally { if (id === token) $("fxAdd").disabled = $("endApply").disabled = false; }
    }
    $("fxTry").onclick = () => {
      if (sound) { stop(); return; }
      action(async (id) => {
        const {gain,fade} = params(), it = libraryItem();
        const data = it ? {length:Math.round(Math.min(10,it.b-it.a)*SR)} : F.effect($("fxChoice").value);
        if (it) data.channels = await read(X.recs.get(it.rec),Math.round(it.a*SR),data.length);
        if (token !== id) return;
        const amp = 10**(gain/20), N = data.length;
        let peak = 0;
        for (const ch of data.channels) for (let i=0; i<N; i++) {
          const val = ch[i] * amp * (fade ? Math.min(1,(N-i)/(SR*fade)) : 1);
          peak = Math.max(peak,Math.abs(val)); ch[i] = Math.tanh(val);
        }
        message("Source peak " + (peak ? (20*Math.log10(peak)).toFixed(1) + " dBFS" : "silent") +
          (peak > 1 ? ". Reduce gain to avoid limiting." : "") + (it && it.b-it.a > 10 ? " First 10 seconds." : ""),peak>1);
        $("fxTry").textContent = "Stop";
        playBuffer(data, stop);
      });
    };
    $("fxAdd").onclick = () => action(async (id) => {
      const {gain,fade} = params(), el = $("fxChoice"), it = libraryItem();
      const data = it ? null : F.effect(el.value), at = +$("fxAt").value - (el.value === "rise" ? data.length / SR : 0);
      await insert(data, it ? it.name : el.selectedOptions[0].text, at, id, it, gain, fade);
    });
    for (const el of $("formFinish").querySelectorAll("select,input")) el.onchange = () => { stop(); message(); endInfo(); };
    function endInfo() {
      const kind = $("endKind").value;
      $("endLength").disabled = !["hold","fade"].includes(kind);
      $("endInfo").textContent = {
        fade:"Fade the entire output. This overrides the export end fade.",
        stop:"Remove everything after " + fmt(anchor,2) + " on every track. Undo restores the cuts.",
        hold:"Repeat and release a short slice of the current ending on a separate track.",
        hit:"Place a short impact at the end of the music. This adds 0.85 s.",
        clear:"Return to the normal export fade."
      }[kind] + (X.mix.endingFade != null ? " Current fade " + X.mix.endingFade + " s." : "");
    }
    $("endTry").onclick = () => {
      if (P.plan) { stop(); return; }
      stop(); message();
      const to = outputLength();
      if (!to) return;
      A.playJob(job,{at:Math.max(0,to-7),to});
      $("endTry").textContent = "Stop";
      follow(token);
    };
    $("formScan").onclick = () => {
      if ($("formScan").textContent === "Cancel scan") { stop(); message(); return; }
      action(async (id) => {
        const jb = job().jb;
        if (!jb.total) throw Error("Make a track audible first.");
        $("formScan").textContent = "Cancel scan";
        let peak = 0, at = 0, offset = 0;
        for await (const block of M.render(jb,await A.dsp(),need,{alive:()=>id===token})) {
          if (id !== token) return;
          for (const channel of block) for (let i=0; i<channel.length; i++) {
            const v = Math.abs(channel[i]);
            if (v > peak) { peak = v; at = offset+i; }
          }
          offset += block[0].length;
          message("Checking mix · " + Math.round(offset/jb.total*100) + "%");
        }
        if (id !== token) return;
        $("formScan").textContent = "Check peaks";
        message(peak ? "Mix sample peak " + (20*Math.log10(peak)).toFixed(2) + " dBFS at " + fmt(at/SR) +
          (peak >= 1 ? ". Lower the gain before export." : ".") : "Mix is silent.",peak >= 1 || !peak);
      });
    };
    $("endApply").onclick = () => action(async (id) => {
      const kind = $("endKind").value, duration = $("endLength").valueAsNumber, end = outputLength();
      if (["hold","fade"].includes(kind) && !(duration >= .1 && duration <= 10)) throw Error("Choose 0.1 to 10 seconds.");
      if (!end) throw Error("Make a track audible first.");
      if (kind === "hit") return insert(F.effect("impact"),"Impact",end,id,null,-3,.05);
      if (kind === "hold") {
        const jb = job().jb, n = Math.min(Math.round(.24*SR),jb.total);
        if (n < .05*SR) throw Error("The ending is too short to sustain.");
        jb.fo = 0;
        const channels = [new Float32Array(n),new Float32Array(n)];
        let offset = 0;
        for await (const block of M.render(jb,await A.dsp(),need,{from:jb.total-n,alive:()=>id===token})) {
          if (id !== token) return;
          block.forEach((ch,k) => channels[k].set(ch,offset)); offset += block[0].length;
        }
        if (id !== token) return;
        return insert(F.hold(channels,duration),"Held tail",end,id);
      }
      if (kind === "stop") {
        if (anchor < .05 || anchor >= end) throw Error("Move the playhead inside the music first.");
        const copy = structuredClone(X.mix);
        for (const t of copy.tracks) M.cutStretch(copy,t.id,anchor,M.lengthOf(copy)+1,false);
        if (!copy.clips.length || !copy.clips.some((c) => ready(c.rec) && M.audible(copy).has(c.track))) throw Error("That cut would leave no audio.");
        if (M.conflict(copy)) throw Error(M.conflict(copy));
        copy.endingFade = .005;
        edit(() => { X.mix = copy; });
      } else {
        if (kind === "fade" && duration > end) throw Error("Choose a fade shorter than the routine.");
        edit(() => { if (kind === "clear") delete X.mix.endingFade; else X.mix.endingFade = duration; });
      }
      render(); message("Ending updated. Play ending to check the finish.");
    });
    const studio = root.TBStudioView(A, { X, edit, snapshot, job, need, outputLength, read, ready, addItem,
      metadata, message, replace, time, add, action, stop, render, close, playBuffer, insert, button, cues,
      anchor:()=>anchor, active:id=>dlg.open && token===id });
    return {clock, drawCues, overTime, drop, open};
  };
})(window);
