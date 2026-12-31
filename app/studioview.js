/* Form tools for source discovery, timing proposals and the final sound check. */
(function(root) {
  "use strict";
  root.TBStudioView = function(A,ui) {
    const { $, P, fmt } = A, M=root.TBMix, F=root.TBForms, T=root.TBStudio, SR=M.SR;
    const { X,job,need,edit,read,ready,action,active,addItem,message,stop,time,replace,outputLength,render,close,button,playBuffer }=ui;
    const graph=$("mapGraph"), source=$("mapSource");
    const keys=new Map();
    let epoch=-1, map, selected, frame, fit, choice;
    const item = ()=>X.mix.bin.find(it=>it.id===Number(source.value));
    const available = ()=>X.mix.bin.filter(it=>ready(it.rec) && !it.parts);
    function play(make,at,to,btn) {
      if (P.plan && btn.dataset.playing) { stop(); return; }
      stop();
      A.playJob(make,{at,to});
      btn.dataset.playing="true";
      const tick=()=>{
        if(!P.plan) return stop();
        frame=requestAnimationFrame(tick);
      };
      tick();
    }
    for(const name of Object.keys(T.templates)){
      $("cueTemplate").add(new Option(name,name));
      $("starterTemplate").add(new Option(name,name));
    }
    $("starterTemplate").add(new Option("Blank routine",""),0);
    $("starterTemplate").value="";
    $("cueUse").onclick=()=>{
      const length=outputLength();
      if(!length) return message("Make the routine audible first.",true);
      const name=$("cueTemplate").value;
      ui.metadata(()=>T.addTemplate(X.mix,name,length));
      message(name+" markers added. Rename or move them in Cues & time.");
    };
    function sourceMix(it) {
      const m=M.create();
      M.put(m,{item:it.id,rec:it.rec,track:m.tracks[0].id,a:it.a,b:it.b,at:0});
      return m;
    }
    function analyze(it) {
      const mix=it ? sourceMix(it) : X.mix, jb=job(false,mix).jb;
      const length=jb.total/SR, n=Math.min(7200,Math.max(1,Math.ceil(length*4)));
      const y=T.energy(jb,X.recs,n);
      const beats=[];
      for(const c of mix.clips) {
        if(!M.audible(mix).has(c.track) || c.effect) continue;
        for(const t of X.recs.get(c.rec)?.beats||[]) if(t>=c.a && t<c.b) beats.push(M.toMix(c,t));
      }
      beats.sort((a,b)=>a-b);
      return {mix,y,length,rows:T.sections(y,length,beats)};
    }
    function draw() {
      if (!map || !graph.clientWidth) return;
      const scale=devicePixelRatio||1,w=graph.clientWidth,h=graph.clientHeight;
      graph.width=Math.round(w*scale);graph.height=Math.round(h*scale);
      const ctx=graph.getContext("2d"), {y,length}=map;
      ctx.scale(scale,scale);
      if(!length) return;
      for(let x=0;x<w;x++) {
        const v=y[Math.floor(x*y.length/w)];
        ctx.fillStyle=T.color(v);ctx.globalAlpha=.86;
        ctx.fillRect(x,h-v*(h-4)-1,1,Math.max(1,v*(h-4)));
      }
      const a=time("mapFrom"),b=time("mapTo");
      if(Number.isFinite(a+b)) {
        ctx.fillStyle=A.colours().ink;
        ctx.globalAlpha=.13;ctx.fillRect(a/length*w,0,(b-a)/length*w,h);
        ctx.globalAlpha=1;
        for(const t of [a,b]) ctx.fillRect(A.clamp(t/length*w,0,w-2),0,2,h);
      }
    }
    new ResizeObserver(draw).observe(graph);
    function choose(k) {
      selected=k;
      const row=map.rows[k];
      $("mapFrom").value=fmt(row?.a||0);
      $("mapTo").value=fmt(row?.b||0);
      $("mapLabel").value=row?.label||"";
      [...$("mapList").children].forEach((el,i)=>el.setAttribute("aria-pressed",i===k));
      draw();
    }
    graph.onclick=e=>{
      const t=(e.clientX-graph.getBoundingClientRect().left)/graph.clientWidth*map.length;
      const k=map.rows.findIndex(r=>t>=r.a && t<r.b);
      if(k>=0){stop();choose(k);$("mapList").children[k].scrollIntoView({block:"nearest"});}
    };
    $("mapFrom").oninput=$("mapTo").oninput=draw;
    function harmony() {
      const it=item(), el=$("mapHarmony"), items=available();
      if(!it) {
        el.textContent=keys.size ? items.map(v=>v.name+" · "+(keys.get(v.id)?.label||"uncertain")).join("   /   ") :
          "Estimated mix intensity. Choose a library song to save a section or compare keys.";
        return;
      }
      if(!keys.has(it.id)){el.textContent="Analyze keys to compare the original recordings. Preview any pairing by ear.";return;}
      const key=keys.get(it.id);
      const pairs=items.filter(v=>v!==it && T.compatible(key,keys.get(v.id))).map(v=>v.name);
      el.textContent=(key ? key.label+" · "+key.confidence+" confidence" : "Key uncertain")+
        (pairs.length?" · Try with "+pairs.join(", "):"")+" · Estimate from source audio before pitch edits.";
    }
    function buildMap() {
      const opts=available().map(it=>[it.name,it.id]);
      if(outputLength()) opts.unshift(["Whole routine","mix"]);
      replace("mapSource",opts);
      const it=item();
      map=analyze(it);
      const el=$("mapList"); el.replaceChildren();
      map.rows.forEach((row,k)=>{
        const btn=button("","Select this section",()=>{stop();choose(k);});
        btn.className="studio-row";
        const stripe=document.createElement("i"), label=document.createElement("b");
        stripe.style.background=T.color(row.level); label.textContent=row.label+(row.repeated?" · possible repeat":"");
        btn.append(stripe,fmt(row.a,1)+" – "+fmt(row.b,1),label,Math.round(row.level*100)+"%");
        el.append(btn);
      });
      $("mapKeep").textContent=it ? "Save excerpt" : "Add cue";
      $("mapPlay").disabled=$("mapKeep").disabled=!map.rows.length;
      $("mapKeys").disabled=!available().length;
      harmony(); choose(0);
      if(!map.rows.length) message("Choose a single continuous source or make a clip audible.",true);
    }
    source.onchange=()=>{stop();message();buildMap();};
    $("mapImport").onclick=()=>{close();$("mixLibrary").click();};
    function range() {
      const a=time("mapFrom"),b=time("mapTo");
      if(!(a>=0 && b-a>=M.SHORT && b<=map.length+.00051)) {
        message("Enter an excerpt of at least 0.05 s inside the displayed audio.",true);return;
      }
      return {a,b:Math.min(map.length,b)};
    }
    $("mapPlay").onclick=()=>{
      const r=range();if(!r)return;
      play(()=>job(false,map.mix),r.a,r.b,$("mapPlay"));
    };
    $("mapKeep").onclick=()=>{
      const r=range();if(!r)return;
      stop();
      const label=$("mapLabel").value.trim()||map.rows[selected].label, it=item();
      if(it){
        edit(()=>{addItem({rec:it.rec,a:it.a+r.a,b:Math.min(it.b,it.a+r.b),name:label,col:it.col});});
        render();message("Saved “"+label+"” in the library. Use Excerpt to append it.");
      } else {
        const q=ui.add(label,r.a,M.cueClip(X.mix,r.a,X.sel)?"music":"time");
        if(q) message("Added “"+label+"” at "+fmt(r.a)+".");
      }
    };
    $("mapKeys").onclick=()=>{
      if($("mapKeys").dataset.playing){stop();message("Key analysis cancelled.");return;}
      action(async id=>{
        $("mapKeys").dataset.playing="true";
        const all=available();
        for(const [i,it] of all.entries()){
          message("Listening to "+(i+1)+" of "+all.length+" · "+it.name);
          const rec=X.recs.get(it.rec), end=Math.min(it.b,it.a+90);
          let result=rec.heard.find(h=>h.res && h.a<=it.a && h.b>=end)?.res;
          if(!result) {
            const ear=(await A.dsp()).beats(SR);
            try {
              for(let pos=Math.round(it.a*SR);pos<Math.round(end*SR);pos+=5*SR){
                if(!active(id))return;
                await ear.push(await read(rec,pos,Math.min(5*SR,Math.round(end*SR)-pos)));
              }
              result={...await ear.result(),t0:it.a};
            } finally {ear.close();}
          }
          if(!active(id)) return;
          keys.set(it.id,T.keyOf(result,it.a,end));harmony();
          await A.sleep(0);
          if(!active(id))return;
        }
        delete $("mapKeys").dataset.playing;message("Analyzed up to the first 90 seconds of each continuous source.");
      });
    };
    function resetFit() {
      fit=null;choice=null;
      $("fitTarget").value=X.mix.target?fmt(X.mix.target,2):"";
      $("fitActions").hidden=true;$("fitChoices").replaceChildren();$("fitDiff").textContent="";
    }
    $("fitTarget").oninput=()=>{stop();fit=null;$("fitActions").hidden=true;$("fitChoices").replaceChildren();$("fitDiff").textContent="";message();};
    $("fitFind").onclick=()=>{
      stop();message();
      const target=time("fitTarget"), delta=target-outputLength();
      const box=$("fitChoices");box.replaceChildren();$("fitActions").hidden=true;
      if(!Number.isFinite(target) || target<.1 || target>86400) return message("Enter a target such as 1:30.",true);
      if(X.mix.clips.some(c=>!ready(c.rec))) return message("Restore all recordings before fitting the mix.",true);
      $("fitDiff").textContent=fmt(outputLength(),2)+" → "+fmt(target,2)+" · "+(delta>=0?"+":"−")+Math.abs(delta).toFixed(3)+" s";
      if(Math.abs(delta)<.0005) return message("The mix already fits.");
      fit=T.fit(X.mix,target,analyze().rows);
      if(!fit.options.length) return message(fit.reasons[0]||"No exact option preserves the finish within the available gaps, overlaps and tempo limits. Try a smaller change.",true);
      function pick(i){
        stop();choice=fit.options[i];choice.mix.target=target;
        [...box.children].forEach((b,k)=>b.setAttribute("aria-pressed",i===k));
        $("fitActions").hidden=false;
      }
      fit.options.forEach((v,i)=>{
        const b=button(v.label+" · Edit at "+fmt(v.at,2)+" · Total "+fmt(v.end,2),"Compare this option",()=>pick(i));
        b.className="studio-row";box.append(b);
      });
      pick(0);
    };
    async function tail(id,seconds){
      const jb=job().jb,n=Math.min(Math.round(.24*SR),jb.total);
      jb.fo=0;
      const channels=[new Float32Array(n),new Float32Array(n)];
      let pos=0;
      for await(const block of M.render(jb,await A.dsp(),need,{from:jb.total-n,alive:()=>active(id)})){
        if(!active(id))return;
        block.forEach((x,k)=>channels[k].set(x,pos));pos+=block[0].length;
      }
      return F.hold(channels,seconds);
    }
    function hearFit(after){
      const btn=$(after?"fitAfter":"fitBefore");
      if(btn.dataset.playing){stop();return;}
      const proposal=choice,mix=after?proposal.mix:X.mix,at=Math.max(0,proposal.at-3);
      if(after && proposal.hold) {
        action(async id=>{
          btn.dataset.playing="true";
          const data=await tail(id,proposal.hold);
          if(!active(id))return;
          const preview=structuredClone(mix),t=M.addTrack(preview,"Held tail");
          const clip=M.put(preview,{at:proposal.at,track:t.id,rec:"tail",a:0,b:proposal.hold,effect:true});
          const jb=M.job(preview,{edge:A.edgeFade()}), from=Math.round(at*SR);
          const channels=[new Float32Array(jb.total-from),new Float32Array(jb.total-from)];
          const original=job().jb.parts;
          for(const part of jb.parts) {
            if(part.ids.includes(clip.id))continue;
            const p=original.find(p=>p.ids[0]===part.ids[0]);
            Object.assign(part,{src:p.src,loud:p.loud,learn:p.learn});
          }
          const input={...need,read:(p,o,n)=>p.ids.includes(clip.id) ? data.channels.map(ch=>ch.slice(o,o+n)):need.read(p,o,n)};
          let pos=0;
          for await(const block of M.render(jb,await A.dsp(),input,{from,alive:()=>active(id)})){
            if(!active(id))return;
            block.forEach((x,k)=>channels[k].set(x,pos));pos+=block[0].length;
          }
          if(active(id))playBuffer({channels,length:channels[0].length},stop);
        });
      } else play(()=>job(false,mix),at,Math.min(T.duration(mix),proposal.at+6),btn);
    }
    $("fitBefore").onclick=()=>hearFit(false);
    $("fitAfter").onclick=()=>hearFit(true);
    $("fitApply").onclick=()=>action(async id=>{
      const p=choice;
      if(p.hold){
        const data=await tail(id,p.hold);
        if(active(id)) await ui.insert(data,"Held tail",p.at,id,null,0,0,p.end);
        if(!active(id))return;
      }else edit(()=>{X.mix=structuredClone(p.mix);});
      render(true);message("Fitted the routine to "+fmt(p.end,3)+". Undo restores the previous mix.");
    });
    const media=root.TBRehearsal(A,ui);
    function enter(page) {
      if(epoch!==X.epoch) { keys.clear();epoch=X.epoch;source.replaceChildren(); }
      media.enter(page);
      if(page==="formMap")buildMap();
      if(page==="formFit")resetFit();
    }
    return {enter,
      refresh(page,reset) {
        if(reset) enter(page);
        else if(page==="formVideo") media.cues();
      },
      stop(){
        cancelAnimationFrame(frame);
        for(const btn of document.querySelectorAll("#dlgForm [data-playing]")) delete btn.dataset.playing;
        media.stop();
      },
      leave(){map=null;fit=null;choice=null;media.leave();}
    };
  };
})(window);
