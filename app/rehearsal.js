/* Video follows the mix playback clock. The competition player owns a
   separate, fully rendered buffer so editing and rehearsal cannot alter it. */
(function(root){
  "use strict";
  root.TBRehearsal=function(A,ui){
    const {$,fmt,clamp,P,S}=A, M=root.TBMix, F=root.TBForms, T=root.TBStudio, SR=M.SR;
    const {X,metadata,action,active,stop,message,replace,job,need,outputLength,button,ready}=ui;
    const video=$("videoPlayer"), seek=$("videoSeek"), screen=$("stageScreen"), dlg=$("dlgStage");
    let url,videoTick,loading=0,stageBuffer,scanSource,sourceNode,stageTick,holdTimer,started,release;
    const offset=()=>X.mix.video?.offset||0;
    function cues(){
      replace("videoCue",[["Music start",0],["Editor playhead",ui.anchor()],...ui.cues().map(q=>[q.label+" · "+fmt(q.at,2),q.at])]);
    }
    function position(){
      const t=video.currentTime;
      seek.value=t;
      const m=t-offset();
      $("videoClock").textContent="Video "+fmt(t)+" · Music "+(m<0?"−":"")+fmt(Math.abs(m));
    }
    function detach(){
      loading++;
      cancelAnimationFrame(videoTick);
      video.pause();
      video.onloadedmetadata=video.onerror=null;
      video.removeAttribute("src");video.load();
      if(url)URL.revokeObjectURL(url);
      url=null;
      $("videoTools").hidden=true;
    }
    function mount(){
      detach();cues();
      const v=X.mix.video, asset=v && X.videos.get(v.ref);
      $("videoName").textContent=v ? v.name : "Choose a local recording of the form.";
      $("videoChoose").textContent=v?"Relink video…":"Choose video…";
      if(!v)return;
      if(!asset){message("Relink the original video to use the saved offset and cues.",true);return;}
      $("videoOffset").value=v.offset;
      $("videoFPS").value=v.fps;
      video.muted=true;
      video.onloadedmetadata=()=>{
        if(!Number.isFinite(video.duration) || !video.videoWidth) return message("This file has no playable video.",true);
        $("videoTools").hidden=false;
        seek.max=video.duration;
        video.currentTime=clamp(ui.anchor()+v.offset,0,video.duration);
        $("videoFrom").value=fmt(Math.max(0,-v.offset));
        $("videoTo").value=fmt(Math.min(outputLength(),video.duration-v.offset));
        position();
      };
      video.onerror=()=>message("This video is unavailable in this browser. Relink a playable local file.",true);
      url=URL.createObjectURL(asset.blob);video.src=url;
    }
    $("videoChoose").onclick=()=>$("videoInput").click();
    $("videoInput").onchange=async e=>{
      const file=e.target.files[0];e.target.value="";
      if(!file)return;
      stop();message("Reading video…");
      const request=++loading, probe=document.createElement("video"), link=URL.createObjectURL(file);
      try{
        probe.muted=true;
        await new Promise((resolve,reject)=>{
          const failed=()=>reject(Error("Choose a video supported by this browser. The previous recording is unchanged."));
          const timer=setTimeout(failed,15000);
          probe.onloadeddata=()=>{clearTimeout(timer);if(!probe.videoWidth || !Number.isFinite(probe.duration))failed();else resolve();};
          probe.onerror=()=>{clearTimeout(timer);failed();};
          probe.src=link;
        });
        if(loading!==request)return;
        const H=root.TBHistory, ref=H.newId(), asset={blob:file,aid:null};
        if(file.size<=A.AUDIO_MAX){
          try{const aid=H.newId();await H.putAudio(aid,file);asset.aid=aid;}catch{}
        }
        if(loading!==request)return;
        X.videos.set(ref,asset);
        metadata(()=>{X.mix.video={ref,name:file.name,size:file.size,offset:offset(),fps:X.mix.video?.fps||30};});
        message(asset.aid?"Video linked locally. Align a frame with the music.":"Video linked for this session. Relink it after reopening or include it in a portable project.");
        mount();
      }catch(err){if(request===loading)message(err.message,true);}
      finally{probe.removeAttribute("src");probe.load();URL.revokeObjectURL(link);}
    };
    function jump(t){stop();video.currentTime=clamp(t,0,video.duration);position();}
    seek.oninput=()=>jump(+seek.value);
    video.onseeked=position;
    $("videoNext").onclick=()=>jump(video.currentTime+1/X.mix.video.fps);
    $("videoPrev").onclick=()=>jump(video.currentTime-1/X.mix.video.fps);
    $("videoFPS").onchange=()=>{stop();metadata(()=>{X.mix.video.fps=+$("videoFPS").value;});};
    function align(t){
      stop();
      if(!Number.isFinite(t)||t<=-outputLength()||t>=video.duration){
        $("videoOffset").value=offset();return message("Choose an offset where music and video overlap.",true);
      }
      metadata(()=>{X.mix.video.offset=Math.round(t*1000)/1000;});
      $("videoOffset").value=offset();
      $("videoFrom").value=fmt(Math.max(0,-offset()));
      $("videoTo").value=fmt(Math.min(outputLength(),video.duration-offset()));
      position();message("Aligned. Scrub to a move or play the overlap.");
    }
    $("videoOffset").onchange=()=>align($("videoOffset").valueAsNumber);
    $("videoAlign").onclick=()=>align(video.currentTime-Number($("videoCue").value));
    $("videoMark").onclick=()=>{
      const at=video.currentTime-offset();
      if(at<0 || at>outputLength())return message("Move to a frame inside the routine.",true);
      const name=$("videoMove").value.trim()||"Move "+(ui.cues().length+1);
      const cue=ui.add(name,at,M.cueClip(X.mix,at,X.sel)?"lock":"time");
      $("videoMove").value="";
      message(name+" · "+fmt(at)+(cue?.locked?" · Hit locked.":" · Fixed time."));
    };
    $("videoPlay").onclick=()=>{
      if(P.plan){stop();return;}
      stop();message();
      const a=ui.time("videoFrom"),b=ui.time("videoTo"),rate=+$("videoSpeed").value;
      if(!(a>=0 && b-a>.049 && b<=outputLength()+.00051 && a+offset()>=-.00051 && b+offset()<=video.duration+.00051))
        return message("Set a range inside both the music and the video.",true);
      const mix=F.practice(X.mix,rate), make=()=>({...job(false,mix),rate});
      video.muted=true;
      video.currentTime=clamp(a+offset(),0,video.duration);
      video.playbackRate=rate;
      if($("videoLoop").checked)A.startLoop({make,at:a/rate,to:b/rate});
      else A.playJob(make,{at:a/rate,to:b/rate});
      $("videoPlay").textContent="Stop";
      let waiting=false;
      const tick=()=>{
        if(!P.plan){stop();position();return;}
        if(Number.isFinite(P.t0)){
          const wanted=clamp(S.playhead+offset(),0,video.duration);
          if(Math.abs(video.currentTime-wanted)>.065 && !video.seeking)video.currentTime=wanted;
          if(video.paused && !waiting){
            waiting=true;
            video.play().catch(err=>{if(err.name!=="AbortError"){stop();message("Video playback failed. Try a different encoding.",true);}}).finally(()=>{waiting=false;});
          }
          position();
        }else video.pause();
        videoTick=requestAnimationFrame(tick);
      };
      tick();
    };
    for(const id of ["videoLoop","videoSpeed","videoFrom","videoTo"]) $(id).onchange=stop;

    // The scanner reads final stereo samples including fades, clipping protection
    // and any effect tracks. The competition player reuses that exact render.
    function report(result,title){
      const box=$("stageIssues");box.replaceChildren();
      const peak=result.peak?(20*Math.log10(result.peak)).toFixed(2)+" dBFS":"silent";
      $("stageReport").textContent=title+" · "+fmt(result.length,3)+" · Peak "+peak+" · "+(result.issues.length?result.issues.length+" to review":"No issues detected");
      for(const issue of result.issues){
        const row=document.createElement("div");row.className="studio-row";
        const label=document.createElement("b"); label.textContent=issue.label;
        const jump=button(fmt(issue.at,2),"Jump to this time in the mix",()=>{ui.close(issue.at);A.reveal(issue.at,issue.at+.5);});
        jump.className="linkbtn";
        const hear=button("Listen","Audition this point",()=>{
          const a=Math.max(0,issue.at-1.5), b=Math.min(result.length,Math.min(issue.end,issue.at+4)+1.5);
          stop();
          if(scanSource){
            const l=Math.round(a*SR), r=Math.round(b*SR);
            const channels=Array.from({length:Math.min(2,scanSource.numberOfChannels)},(_,i)=>scanSource.getChannelData(i).slice(l,r));
            ui.playBuffer({channels,length:r-l},stop);
          }else A.playJob(job,{at:a,to:b});
          $("stageStop").hidden=false;
        });
        row.append(jump,label,hear,button("Accept","Dismiss intentional sound or silence for this check",()=>{
          row.remove();
          $("stageReport").textContent=title+" · "+fmt(result.length,3)+" · Peak "+peak+" · "+box.children.length+" to review";
          if(!box.children.length)$("stageReport").textContent=title+" · "+fmt(result.length,3)+" · Peak "+peak+" · Reviewed";
        }));
        box.append(row);
      }
    }
    function check(preload,file){
      action(async id=>{
        const scan=T.inspector(SR);
        $("stageStop").hidden=false;
        $("stageIssues").replaceChildren();
        $("stageReport").textContent="Preparing audio…";
        scanSource=null;
        if(file){
          const buf=await A.loadAudio(file,file.name,Infinity);
          if(!active(id))return;
          if(buf.long || buf.sampleRate!==SR) throw Error("This file is too long to inspect in memory.");
          const channels=Array.from({length:Math.min(2,buf.numberOfChannels)},(_,i)=>buf.getChannelData(i));
          for(let s=0;s<buf.length;s+=SR*10){
            scan.push(channels.map(ch=>ch.subarray(s,s+SR*10)));
            await A.sleep(0);if(!active(id))return;
          }
          scanSource=buf;
        }else{
          const jb=job().jb;
          if(!jb.total || X.mix.clips.some(c=>M.audible(X.mix).has(c.track)&&!ready(c.rec)))
            throw Error("Restore all audible recordings first.");
          if(preload && jb.total>SR*900) throw Error("Use a routine up to 15 minutes for full preloading.");
          const buf=preload ? A.audioCtx().createBuffer(2,jb.total,SR) : null;
          let offset=0;
          for await(const block of M.render(jb,await A.dsp(),need,{alive:()=>active(id)})){
            if(!active(id))return;
            scan.push(block);
            if(buf)block.forEach((ch,k)=>buf.copyToChannel(ch,k,offset));
            offset+=block[0].length;
            $("stageReport").textContent="Checking mix · "+Math.round(100*offset/jb.total)+"%";
          }
          if(!active(id))return;
          if(buf){
            if(offset!==jb.total)throw Error("The render was interrupted. Prepare the mix again.");
            stageBuffer=buf;$("stageOpen").hidden=false;
          }
        }
        report(scan.finish(),file?file.name:"Mix");
        $("stageStop").hidden=true;
        if(preload)message("Loaded the entire mix. Review the sound check, then open the player.");
      });
    }
    $("stageCheck").onclick=()=>check(false);
    $("stageExport").onclick=()=>{ui.close();$("btnShowExport").click();};
    $("stageLoad").onclick=()=>check(true);
    $("stageFile").onclick=()=>$("stageInput").click();
    $("stageInput").onchange=e=>{const f=e.target.files[0];e.target.value="";if(f)check(false,f);};
    $("stageStop").onclick=()=>{stop();message("Stopped.");};
    function clock(t){
      $("stageTime").textContent=fmt(t,1);
      $("stageProgress").value=t/stageBuffer.duration;
      $("stageLeft").textContent=fmt(stageBuffer.duration-t,1)+" remaining";
    }
    function disarm(){
      clearTimeout(holdTimer);holdTimer=null;
      $("stageHold").textContent="Hold to stop";
    }
    function finish(text){
      disarm();cancelAnimationFrame(stageTick);
      if(sourceNode){
        sourceNode.onended=null;sourceNode.stop();sourceNode.disconnect();sourceNode=null;
      }
      if(release){release();release=null;}
      $("stageGo").hidden=false;$("stageHold").hidden=true;$("stageClose").disabled=false;
      $("stageGo").textContent="Play again";$("stageState").textContent=text;
    }
    $("stageOpen").onclick=()=>{
      if(!stageBuffer)return;
      stop();
      $("stageName").textContent=$("mixName").textContent;
      $("stageGo").textContent="Start";$("stageState").textContent="Ready";
      clock(0);dlg.showModal();$("stageGo").focus();
      screen.requestFullscreen?.().catch(()=>{});
    };
    function exit(){
      if(sourceNode)return;
      if(document.fullscreenElement===screen)document.exitFullscreen().catch(()=>{});
      dlg.close();
    }
    $("stageClose").onclick=exit;
    dlg.oncancel=e=>{e.preventDefault();exit();};
    $("stageGo").onclick=async()=>{
      if(sourceNode || !stageBuffer)return;
      const ctx=A.audioCtx();
      try{
        if(ctx.state!=="running")await ctx.resume();
        if(!dlg.open || sourceNode)return;
        const node=ctx.createBufferSource();
        node.buffer=stageBuffer;node.connect(ctx.destination);
        sourceNode=node;
        node.onended=()=>{clock(stageBuffer.duration);finish("Complete");};
        const interrupt=()=>{if(ctx.state!=="running")finish("Audio interrupted. Check the device before restarting.");};
        ctx.addEventListener("statechange",interrupt);
        release=()=>ctx.removeEventListener("statechange",interrupt);
        $("stageGo").hidden=true;$("stageHold").hidden=false;$("stageClose").disabled=true;
        $("stageState").textContent="Playing · Hold Stop or the S key for 1.2 seconds";
        started=ctx.currentTime;node.start();
        const tick=()=>{clock(Math.min(stageBuffer.duration,ctx.currentTime-started));stageTick=requestAnimationFrame(tick);};
        tick();
      }catch{finish("Unable to start. Check your audio device.");}
    };
    const hold=$("stageHold");
    function arm(){
      if(!sourceNode || holdTimer)return;
      hold.textContent="Keep holding…";
      holdTimer=setTimeout(()=>finish("Stopped"),1200);
    }
    hold.onpointerdown=e=>{if(e.isPrimary && e.button===0){hold.setPointerCapture(e.pointerId);arm();}};
    hold.onpointerup=hold.onpointercancel=hold.onlostpointercapture=disarm;
    dlg.onkeydown=e=>{
      if(sourceNode && (e.key.toLowerCase()==="s" || (e.target===hold && ["Enter"," "].includes(e.key)))){
        e.preventDefault();if(!e.repeat)arm();
      }
    };
    dlg.onkeyup=disarm;
    window.addEventListener("blur",disarm);
    function clearStage(){
      stageBuffer=scanSource=null;$("stageOpen").hidden=true;
      $("stageReport").textContent="Check for sample peaks, silence of 0.45 seconds or longer and abrupt edges.";
      $("stageIssues").replaceChildren();
    }
    return {
      cues,
      enter(page){
        if(page==="formVideo")mount();else if(url || loading)detach();
        clearStage();
      },
      stop(){
        cancelAnimationFrame(videoTick);video.pause();loading++;
        $("videoPlay").textContent="Play range";$("stageStop").hidden=true;
      },
      leave(){detach();clearStage();}
    };
  };
})(window);
