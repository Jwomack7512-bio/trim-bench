/* Local musical estimates and reversible proposals. All coordinates in the
   routine map are in seconds of output, including variable playback speeds. */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./mix.js"),require("./forms.js"),require("./dsp.js"));
  else root.TBStudio = factory(root.TBMix,root.TBForms,root.TBDsp);
})(typeof self !== "undefined" ? self : globalThis, function(M,F,D) {
  "use strict";
  const clamp = (v,a,b) => Math.max(a,Math.min(v,b));
  const average = x => x.reduce((sum,v)=>sum+v,0)/Math.max(1,x.length);
  function smooth(power) {
    let peak = 0;
    const values = power.map((v,i)=>{
      const p = ((power[i-1] ?? v)+2*v+(power[i+1] ?? v))/4;
      peak = Math.max(peak,p);
      return p;
    });
    return values.map(p=>p<1e-9 ? 0 : clamp(1+10*Math.log10(p/peak)/34,0,1));
  }
  // An inexpensive estimate for the timeline. Use the full stereo render for
  // export checks. Combine powers, so simultaneous sources share one scale.
  function energy(jb,recs,n,span = jb.total/M.SR) {
    const y = new Float32Array(n), step = span*M.SR/n;
    if (!step) return y;
    for (const p of jb.parts) {
      const prep = recs.get(p.rec)?.prep;
      if (!prep) continue;
      const gain = D.dbToGain(p.gain), unit = prep.envHop*M.SR;
      for (let k=Math.floor(p.at/step); k<Math.min(n,Math.ceil((p.at+p.n)/step)); k++) {
        const l = Math.max(0,k*step-p.at), r = Math.min(p.n,(k+1)*step-p.at);
        const t = (l+r)*.5, ix = p.at+t;
        if (p.marks.some(m => m.at <= t && t < m.until)) continue;
        const from = Math.floor((p.seg.a+l*p.speed)/unit), to = Math.ceil((p.seg.a+r*p.speed)/unit);
        let sum = 0;
        for(let j=from;j<to;j++) sum += prep.env[j] || 0;
        let a = gain * (p.line ? D.lineGain(D.lineAt(p.line,t)) : 1);
        if (p.fi) a *= Math.min(1,t/p.fi);
        if (p.fo) a *= Math.min(1,(p.n-t)/p.fo);
        if (p.bi) a *= Math.sin(Math.min(1,t/p.bi.n)*Math.PI/2);
        if (p.bo) a *= Math.sin(Math.min(1,(p.n-t)/p.bo.n)*Math.PI/2);
        if (jb.fi) a *= Math.min(1,ix/jb.fi);
        if (jb.fo) a *= Math.min(1,(jb.total-ix)/jb.fo);
        y[k] += a*a*sum/Math.max(1,to-from)*(r-l)/step;
      }
    }
    return smooth(y);
  }
  const profiles = [
    [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
    [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17]
  ];
  function key(scores) {
    const center = average(scores), roots = [];
    if (center<1e-7 || scores.filter(v=>v>center*.8).length<3) return null;
    for (const [minor,profile] of profiles.entries()) {
      const mean = average(profile);
      for (let root=0;root<12;root++) {
        let xy=0, xx=0, yy=0;
        for (let j=0;j<12;j++) {
          const a = scores[(j+root)%12]-center, b = profile[j]-mean;
          xy+=a*b; xx+=a*a; yy+=b*b;
        }
        roots.push({root,minor,score:xy/Math.sqrt(xx*yy||1)});
      }
    }
    roots.sort((a,b)=>b.score-a.score);
    const best = roots[0], gap = best.score-roots[1].score;
    if(best.score<.42 || gap<.012) return null;
    const note = ["C","C♯","D","E♭","E","F","F♯","G","A♭","A","B♭","B"][best.root];
    return {...best,label:note+(best.minor?" minor":" major"),confidence:gap>.1 && best.score>.67?"high":gap>.05?"medium":"low"};
  }
  function keyOf(result,a,b) {
    if(!result || b-a<2) return null;
    const scores = Array(12).fill(0), {step,steps,t0=0} = result;
    for(let i=Math.max(0,Math.floor((a-t0)/step)); i<Math.min(steps.length/D.LOOK,(b-t0)/step);i++)
      for(let k=0;k<12;k++) scores[k]+=steps[i*D.LOOK+D.BANDS+k];
    return key(scores);
  }
  function compatible(a,b) {
    if(!a || !b) return false;
    const delta = (a.root+a.minor*3-b.root-b.minor*3+12)%12;
    return [0,5,7].includes(delta);
  }
  // First find changes in sustained intensity, then split longer stretches
  // near a beat or a quiet valley. Repetition needs matching shape and dynamics.
  function sections(values,length,beats=[]) {
    const n = values.length, step = length/n;
    if(!n || !length) return [];
    const slice = (a,b)=>values.slice(Math.max(0,a),Math.min(n,b));
    const window = Math.max(1,Math.round(2/step)), points=[0];
    const candidates = [];
    for(let i=window;i<n-window;i++) {
      const diff = Math.abs(average(slice(i-window,i))-average(slice(i,i+window)));
      const score = diff + Math.max(0,(values[i-window]+values[i+window])/2-values[i])*.45;
      if(score>.14) candidates.push({i,score});
    }
    const min = Math.max(3.5,length/90)/step;
    for(const {i} of candidates.sort((a,b)=>b.score-a.score)) {
      if(n-i>=min && points.every(k=>Math.abs(k-i)>=min)) points.push(i);
    }
    points.push(n); points.sort((a,b)=>a-b);
    const boundaries = [0];
    for(let j=1;j<points.length;j++) {
      const l = points[j-1], r = points[j], count=Math.ceil((r-l)*step/Math.max(16,length/60));
      for(let k=1;k<=count;k++) {
        const ix = Math.round(l+(r-l)*k/count);
        if(ix===n) { boundaries.push(length); continue; }
        const target = ix*step, near = beats[M.nearest(beats,target)];
        boundaries.push(Math.abs(near-target)<.35 ? near : target);
      }
    }
    const rows = [];
    for(let j=1;j<boundaries.length;j++){
      const a=boundaries[j-1], b=boundaries[j];
      const part=slice(Math.round(a/step),Math.round(b/step)), level=average(part);
      const shape = Array.from({length:12},(_,k)=>part[Math.floor(k*part.length/12)]||0);
      const repeated = Math.max(...shape)-Math.min(...shape)>.12 && rows.some(p=>
        Math.abs((p.b-p.a)/(b-a)-1)<.15 && average(p.shape.map((x,i)=>Math.abs(x-shape[i])))<.075);
      const change = average(shape.slice(-4))-average(shape.slice(0,4));
      const label = level<.025 ? "Quiet" : repeated ? "Chorus" :
        rows.length && level-rows.at(-1).level>.32 && level>.68 ? "Drop" :
        change>.19 ? "Build" : j===1 && boundaries.length>2 ? "Intro" :
        j===boundaries.length-1 && rows.length ? "Ending" : level>.79 ? "High energy" : "Verse";
      rows.push({a,b,label,level,repeated,shape});
    }
    return rows;
  }
  const templates = {
    Traditional:[[0,"Opening bow"],[.22,"Controlled movement"],[.52,"Power sequence"],[.85,"Final attack"],[.97,"Closing stance"]],
    Creative:[[0,"Opening"],[.18,"Build"],[.4,"Kick sequence"],[.65,"Controlled movement"],[.9,"Final attack"]],
    Extreme:[[0,"Opening hit"],[.15,"Build"],[.32,"Jump sequence"],[.57,"Power sequence"],[.8,"Final combination"],[.95,"Final attack"]],
    Weapons:[[0,"Opening stance"],[.2,"Weapon release"],[.39,"Catch"],[.58,"Spin sequence"],[.87,"Final strike"]]
  };
  function addTemplate(mix,name,length) {
    if (!templates[name] || !(length>0)) return;
    for(const [f,label] of templates[name]) M.addCue(mix,label,f*length,"time",null,true);
  }
  const duration = mix => {
    const heard=M.audible(mix);
    return mix.clips.reduce((v,c)=>heard.has(c.track)?Math.max(v,M.endOf(c)):v,0);
  };
  function fit(mix,target,rows=[]) {
    const orig=duration(mix), delta=orig-target, options=[], reasons=new Set();
    if (!orig || !Number.isFinite(target) || target<.1 || Math.abs(delta)<.0005) return {options,reasons:[]};
    const heard=M.audible(mix);
    function offer(copy,label,at,priority,extra={}) {
      const reason = M.conflict(copy);
      if (reason) {reasons.add(reason);return;}
      const end = duration(copy)+(extra.hold||0);
      if (Math.abs(end-target)>.0005 || copy.clips.some(c=>M.lenOf(c)<M.SHORT-1e-7)) return;
      if (copy.endingFade>end || (!extra.hold && M.job(copy).total>Math.round(target*M.SR)+1)) return;
      if ((copy.cues||[]).some(q=>q.clip!=null && M.cueTime(copy,q)==null || q.clip==null && q.at>end+.0005)) {
        reasons.add("An edit would remove a cue or leave it past the finish."); return;
      }
      M.syncCues(copy);
      options.push({mix:copy,label,at,priority,end,...extra});
    }
    const active=mix.tracks.filter(t=>heard.has(t.id)&&M.on(mix,t.id).length);
    if(delta>0){
      // Shorten actual silent gaps across all layers. Shift the same amount
      // on every audible track so effects keep their timing against the music.
      const copy=structuredClone(mix);
      let last=0, remaining=delta, first, gaps=0;
      for(const c of copy.clips.filter(c=>heard.has(c.track)).sort((a,b)=>a.at-b.at)){
        const take=Math.min(remaining,Math.max(0,c.at-last));
        if(take>0){first??=last; gaps++;remaining-=take;}
        last=Math.max(last,M.endOf(c));
        c.at=Math.max(0,c.at-(delta-remaining));
      }
      if(gaps && remaining<.0005) offer(copy,"Shorten "+gaps+(gaps===1?" gap":" gaps"),first,1);
      if(active.length===1){
        const id=active[0].id, d=M.sequence(mix,id);
        let left=delta, start, joins=0;
        for(let k=0;k<d.gaps.length && left>.00001;k++){
          const p=d.clips[k],c=d.clips[k+1];
          if(d.gaps[k]>.001 || p.fx?.fo!=null || c.fx?.fi!=null) continue;
          const room=Math.min(2,M.lenOf(p)/2,M.lenOf(c)/2)+d.gaps[k];
          if(room<=0) continue;
          const amount=Math.min(left,room);
          d.gaps[k]-=amount; left-=amount; joins++;start??=M.endOf(p)+d.gaps[k];
        }
        if(joins && left<.0005 && !M.arrange(d)) offer(d.mix,"Extend "+joins+(joins===1?" crossfade":" crossfades"),start,2);
        // Remove a whole repeat only. Never describe an arbitrary cut as a repeat.
        const cs = M.on(mix,id);
        const repeats = rows.filter(r=>r.repeated).map(r=>({a:r.a,b:r.b}));
        cs.forEach((c,k)=>{
          if(k && k<cs.length-1 && cs.slice(0,k).some(p=>p.rec===c.rec && Math.abs(p.a-c.a)<.02 && Math.abs(p.b-c.b)<.02))
            repeats.push({a:c.at,b:M.endOf(c)});
        });
        for(const r of repeats) {
          if(r.a<.1 || r.b>orig-.1 || Math.abs(r.b-r.a-delta)>.0005) continue;
          const alt=structuredClone(mix);
          if((alt.cues||[]).some(q=>q.clip && q.at>=r.a && q.at<r.b)) continue;
          M.cutStretch(alt,id,r.a,r.b,true);
          offer(alt,"Remove repeat at "+r.a.toFixed(2)+" s",r.a,3);
        }
      }
    } else if(-delta<=10 && -delta>=.1 && !mix.tracks.some(t=>t.solo) && orig>=.05){
      offer(structuredClone(mix),"Hold the ending for "+(-delta).toFixed(2)+" s",orig,1,{hold:-delta});
    }
    // Stretch only the final clip if this protects earlier choreography.
    if(active.length===1){
      const alt=structuredClone(mix), cs=M.on(alt,active[0].id), last=cs.at(-1);
      const ratio=M.lenOf(last)/(target-last.at), speed=M.speedOf(last)*ratio;
      if(cs.length>1 && ratio>=.8 && ratio<=1.25 && speed>=.5 && speed<=2 &&
        M.endOf(cs.at(-2))-last.at <= (target-last.at)/2){
        last.fx={...last.fx,speed};
        offer(alt,"Last clip tempo "+percent(ratio),last.at,4);
      }
    }
    const ratio=orig/target;
    if(ratio>=.8 && ratio<=1.25 && mix.clips.every(c=>M.speedOf(c)*ratio>=.5 && M.speedOf(c)*ratio<=2)){
      const alt=F.practice(mix,ratio);
      offer(alt,"Whole mix tempo "+percent(ratio),0,5);
    }
    return {options:options.sort((a,b)=>a.priority-b.priority),reasons:[...reasons]};
  }
  const percent = r => (r>1?"+":"") + ((r-1)*100).toFixed(2) + "% · unchanged pitch";
  // Scan both channels, including quiet runs that cross streaming blocks.
  function inspector(sr) {
    let n=0, peak=0, at=0, quiet=0, first=0, last=0, clipped=-sr;
    const issues=[];
    function add(label,a,b) {
      if (issues.length<200) issues.push({label,at:a/sr,end:b/sr});
    }
    function gap(){
      if(quiet>=.45*sr) add("Silence · "+(quiet/sr).toFixed(2)+" s",n-quiet,n);
      quiet=0;
    }
    function push(channels){
      const l=channels[0],r=channels[1]||l;
      for(let i=0;i<l.length;i++,n++){
        const v=Math.max(Math.abs(l[i]),Math.abs(r[i]));
        if(!n) first=v;
        last=v;
        if(v>peak) {peak=v;at=n;}
        if(v>=1) {
          if(n-clipped>=sr/2) add("Possible clipping",n,n+1);
          clipped=n;
        }
        if(v<.001) quiet++; else if(quiet) gap();
      }
    }
    function finish(){
      gap();
      if(first>.035) add("Abrupt start",0,1);
      if(last>.035) add("Abrupt ending",n-1,n);
      return {peak,at:at/sr,length:n/sr,issues:issues.sort((a,b)=>a.at-b.at)};
    }
    return {push,finish};
  }
  const color = v => v>.77 ? "#e79c3e" : v>.46 ? "#32b493" : "#7699c9";
  return {smooth,energy,sections,key,keyOf,compatible,fit,templates,addTemplate,inspector,duration,color};
});
