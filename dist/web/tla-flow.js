// Layout and interaction model for built-in tla-path views. Keys always
// identify occurrences in this branch, even for repeated calls to one site.
(function(){
  const at=i=>'s'+i;
  function graph(path){
    const {steps,flow={}}=path,edges=[],options=[],labels=new Map(),vertices=new Map();
    const params=new Map();
    for(const {name,to} of flow.parameters||[]){
      if(!steps[to])continue;
      if(!params.has(name)){
        const key='p'+params.size;
        params.set(name,key);
        vertices.set(key,{name,index:to,kind:'input'});
        options.push({key,label:'Input · '+name});
      }
      edges.push({from:params.get(name),to:at(to),via:'parameter'});
    }
    for(const {from,to,via} of flow.edges||[]){
      if(steps[from]&&steps[to]&&from!==to)edges.push({from:at(from),to:at(to),via});
    }
    for(const {name,at:i} of flow.writes||[])if(steps[i]){
      labels.set(at(i),name);
      options.push({key:at(i),label:'Write · '+name+' (#'+(i+1)+')'});
    }
    const used=new Set(edges.flatMap(e=>[e.from,e.to]));
    for(const f of flow.fields||[])used.add(at(f.at));
    steps.forEach((s,i)=>{
      const key=at(i);
      if(used.has(key)||labels.has(key))vertices.set(key,{name:labels.get(key)||s.kind,index:i,kind:s.kind});
    });
    for(const [j,f] of (flow.fields||[]).entries())if(steps[f.at]){
      const key='f'+j;
      vertices.set(key,{name:f.name,index:f.at,kind:'output',expression:f.expression});
      edges.push({from:at(f.at),to:key,via:f.via});
      options.push({key,label:'Output · '+f.name});
    }
    return {vertices,edges,options};
  }

  // Ancestors and descendants are independent traversals. Reversing
  // direction halfway would include siblings through their common consumer.
  function slice(g,focus){
    if(!focus||!g.vertices.has(focus))return g;
    const keep=new Set([focus]),arcs=new Set();
    for(const [a,b] of [['from','to'],['to','from']]){
      const adjacent=new Map(),seen=new Set(),queue=[focus];
      for(const e of g.edges){
        if(!adjacent.has(e[a]))adjacent.set(e[a],[]);
        adjacent.get(e[a]).push(e);
      }
      while(queue.length){
        const id=queue.pop();
        if(seen.has(id))continue;
        seen.add(id);
        for(const e of adjacent.get(id)||[]){arcs.add(e);keep.add(e[b]);queue.push(e[b]);}
      }
    }
    return {vertices:new Map([...g.vertices].filter(([key])=>keep.has(key))),edges:[...arcs]};
  }

  // Reuse horizontal routing tracks only when the two vertical spans are disjoint.
  function tracks(g){
    const order=new Map([...g.vertices.keys()].map((key,i)=>[key,i])),last=[];
    return g.edges.map(e=>{
      const a=order.get(e.from),b=order.get(e.to);
      return {...e,a,b,start:Math.min(a,b),end:Math.max(a,b)};
    }).sort((a,b)=>a.start-b.start||a.end-b.end).map(e=>{
      let lane=last.findIndex(end=>end<e.start);
      if(lane===-1)lane=last.length;
      last[lane]=e.end;
      return {...e,lane};
    });
  }

  function fork(a,b){
    let i=0;
    while(a.siteIds?.[i]&&a.siteIds[i]===b.siteIds?.[i])i++;
    return i;
  }

  const types={Service:'http',Kafka:'k',Postgres:'pg',External:'ext',Code:'code'};
  function target(group){
    return group.effects.map(e=>{
      if(e.kind?.startsWith('kafka')&&e.target?.startsWith('{')){
        try{const t=JSON.parse(e.target);if(t.topicExpression)return t.topicExpression+' (expression)';}catch{}
      }
      return e.target;
    }).join(' · ');
  }
  // One SQL call can read a source table and write a destination. A function
  // reference in the same expression is not evidence of another transfer.
  function direction(effects){
    let incoming=false,outgoing=false;
    for(const {kind} of effects){
      if(['db-read','kafka-consume','http-ingress'].includes(kind))incoming=true;
      else if(kind!=='db-function')outgoing=true;
    }
    return incoming?(outgoing?'both':'in'):'out';
  }
  function route(g){
    const dir=g.direction||direction(g.effects);
    return dir==='in'?g.type+' → Entry':dir==='both'?'Entry ↔ '+g.type:'Entry → '+g.type;
  }
  const api={graph,slice,tracks,fork,target,direction,route};
  if(typeof module!=='undefined'&&module.exports){module.exports=api;return;}
  dt.tlaFlow={...api,render};

  const esc=dt.esc;
  const cut=(s,n)=>{s=String(s??'').replace(/\s+/g,' ');return s.length>n?s.slice(0,n-1)+'…':s;};
  const condition=s=>String(s??'').length>40?String(s).slice(0,17)+'…'+String(s).slice(-22):s;
  const text=(x,y,s,cls='',anchor='start')=>'<text x="'+x+'" y="'+y+'" class="'+cls+'" text-anchor="'+anchor+'">'+esc(s)+'</text>';
  const rect=(x,y,w,h,cls='')=>'<rect class="'+cls+'" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="7"/>';
  const line=(d,cls='')=>'<path d="'+d+'" class="wire '+cls+'"/>';
  const dot=(x,y,r,cls)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" class="'+cls+'"/>';
  const button=(i,title,inner,cls='',action='go')=>'<g role="button" class="node '+cls+'" tabindex="0" data-'+action+'="'+i+'" aria-label="'+esc(title)+'"><title>'+esc(title)+'</title>'+inner+'</g>';
  const motion=d=>'<circle r="5.5" class="packet" opacity="0"><animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.04;.94;1" dur=".55s"/><animateMotion path="'+d+'" dur=".55s"/></circle>';
  const icon={
    http:'M4 3H20V10H4ZM4 14H20V21H4ZM7 6.5H8M7 17.5H8',
    pg:'M4 6C4 1 20 1 20 6C20 11 4 11 4 6V18C4 23 20 23 20 18V6M4 12C4 17 20 17 20 12',
    k:'M8 9A3 3 0 1 0 8 15A3 3 0 1 0 8 9M16 2A3 3 0 1 0 16 8A3 3 0 1 0 16 2M16 16A3 3 0 1 0 16 22A3 3 0 1 0 16 16M10 10L14 7M10 14L14 17',
    ext:'M3 12H20M12 4L20 12L12 20'
  };
  function render(ctx){
    const {path,mode,index,expanded,animate,rows}=ctx;
    const {steps,groups}=path;
    const effects=groups.filter(g=>g.effects);
    const loc=i=>steps[i].source?.line?'L'+steps[i].source.line:'#'+(i+1);
    const style=(g,active)=>[types[g.type]||'ext',active?'current':'',rows[g.index]?.issues.length?'miss':''].join(' ');
    function arrows(g,left,right,y,active,lanes=false){
      const dir=g.direction||direction(g.effects);
      function arrow(inbound,cy){
        const from=inbound?right:left,to=inbound?left:right;
        const d='M'+from+' '+cy+'H'+to;
        return '<g data-direction="'+(inbound?'in':'out')+'">'+line(d,'strong')+
          '<path class="tip" d="M'+to+' '+cy+'l'+(inbound?9:-9)+' -5v10Z"/>'+
          (lanes?dot(from,cy,4,'on'):'')+(active&&animate?motion(d):'')+'</g>';
      }
      return dir==='both'?arrow(true,y-6)+arrow(false,y+6):arrow(dir==='in',y);
    }
    function control(){
      let out='',y=36,last=0,marker=0;
      const ys=[];
      for(const [j,g] of groups.entries()){
        const a=g.index,count=g.count||1,active=index>=a&&index<a+count,open=expanded.has(j);
        const block=steps.slice(a,a+count),guards=block.flatMap((s,i)=>s.assume?[a+i]:[]);
        const first=steps[a],end=block.at(-1),method=first.method||first.package;
        const label=g.runs?(method||first.code):g.type;
        const title=g.runs?(count===1?first.code:label):target(g);
        const sub=g.runs?(count===1?(first.kind==='entry'?'entry':method||first.kind):count+' steps · '+g.runs.length+' package '+(g.runs.length===1?'run':'runs')):first.code;
        const cls=style(g,active);
        const missed=rows.slice(a,a+count).some(r=>r?.issues.length);
        const y0=y;
        for(let i=a;i<a+count;i++)ys[i]=y;
        if(g.runs){
          out+=button(j,(open?'Fold ':'Expand ')+title,
            rect(58,y-24,334,48)+text(74,y-3,cut(title,31),'title')+text(74,y+15,cut(sub,35),'meta')+
            line(open?'M360 '+(y-3)+'l6 6 6-6':'M363 '+(y-6)+'l6 6-6 6','strong'),
            cls+(missed?' miss':''),'block');
          if(!open&&!guards.length){
            const desc=['return','throw','exit'].includes(end.kind)?end.kind:loc(a);
            out+=text(420,y+5,desc,'meta');
          }
        }else{
          out+=button(a,route(g)+' · '+title,rect(58,y-24,334,48)+text(74,y-3,cut(title,31),'title')+
            text(74,y+15,cut(sub,36),'meta')+arrows(g,394,446,y,active)+rect(448,y-21,163,42)+
            '<path stroke-width="1.7" class="symbol" transform="translate(460 '+(y-12)+')" d="'+icon[types[g.type]||'ext']+'"/>'+
            text(493,y+5,cut(g.type,13),'title'),cls);
        }
        if(g.runs&&open){
          for(const run of g.runs){
            y+=35;
            out+=text(79,y+3,cut(run.name,53),'meta');
            for(let i=run.start;i<run.start+run.count;i++){
              y+=33;ys[i]=y;
              const s=steps[i];
              out+=button(i,s.code,rect(77,y-15,534,30)+text(88,y+5,loc(i),'meta')+
                text(145,y+5,cut(s.code,44),'mono')+text(599,y+5,s.assume||'','meta','end'),
                (i===index?'current':'')+(rows[i]?.issues.length?' miss':''));
            }
          }
        }else if(guards.length){
          for(const i of guards){
            const s=steps[i];
            y+=37;ys[i]=y;
            out+=button(i,s.code,rect(77,y-14,534,29)+text(88,y+5,'if','tag')+
              text(115,y+5,condition(s.code),'mono')+text(599,y+5,'assume '+s.assume,'meta','end'),i===index?'current':'');
          }
        }
        if(last)out+=line('M30 '+(last+7)+'V'+(y0-7),a<=index?'strong':'');
        last=y0;
        out+=dot(30,y0,active?8:6,index>=a?'on':'off');
        if(active)marker=ys[index];
        y+=y===y0?59:47;
      }
      if(marker>last)out+=line('M30 '+last+'V'+marker,'strong');
      if(marker)out+=dot(30,marker,6,'on')+dot(30,marker,2.5,'off');
      if(animate&&index&&ys[index-1]!==marker)out+=motion('M30 '+ys[index-1]+'V'+marker);
      return {out,height:y-22,focus:marker};
    }

    function data(){
      const g=slice(ctx.graph,ctx.focus);
      if(!g.vertices.size)return {message:path.flow?'No retained data links on this branch.':'Data dependencies require a Joern entry. Ordered steps supply control flow only.'};
      const links=tracks(g),vertices=[...g.vertices],laneCount=links.reduce((n,e)=>Math.max(n,e.lane+1),1);
      const y=i=>36+60*i;
      let out='',focus,packets='';
      const connected=new Set();
      for(const e of links){
        const from=g.vertices.get(e.from),to=g.vertices.get(e.to);
        const active=from.index===index||to.index===index;
        if(active){connected.add(e.from);connected.add(e.to);}
        const x=427+Math.round((e.lane+1)*178/laneCount),dy=e.a<e.b?10:-10;
        const d='M407 '+y(e.a)+'H'+(x-10)+'q10 0 10 '+dy+'V'+(y(e.b)-dy)+'q0 '+dy+' -10 '+dy+'H407';
        const hint=!['Joern','callee'].includes(e.via);
        out+='<g class="link '+(active?'active':'')+'"><title>'+esc(e.via)+'</title>'+line(d,hint?'dashed':'')+
          '<path class="tip" d="M407 '+y(e.b)+'l9 -5v10Z"/></g>';
        if(active&&animate&&to.index===index)packets+=motion(d);
      }
      for(const [i,[key,n]] of vertices.entries()){
        const s=steps[n.index],active=index===n.index;
        if(active&&key.startsWith('s'))focus=y(i);
        const label=key.startsWith('s')?s.code:n.name;
        const type=key.startsWith('s')&&effects.find(e=>e.index===n.index);
        const sub=key.startsWith('s')?[loc(n.index),type&&route(type),s.method,n.name].filter(Boolean).join(' · '):[n.kind,n.expression].filter(Boolean).join(' · ');
        out+=button(n.index,label,rect(19,y(i)-23,386,46)+text(34,y(i)-2,cut(label,41),'mono bold')+
          text(34,y(i)+15,cut(sub,42),'meta'),[active?'current':'',connected.has(key)?'related':'',type?types[type.type]:''].join(' '));
      }
      return {out:out+packets,height:y(vertices.length-1)+36,focus};
    }

    function calls(){
      if(!effects.length)return {message:'No external call sites mapped on this path. Unresolved or method-only effects appear under assumptions.'};
      const lanes=[...new Set(effects.map(g=>types[g.type]||'ext'))],x=i=>84+Math.round(445*(i+1)/lanes.length);
      const names={http:'Service',pg:'Postgres',k:'Kafka',ext:'External'};
      const height=92+effects.length*94;
      let out='',focus;
      for(const [i,k] of ['code',...lanes].entries()){
        const cx=x(i-1);
        out+='<g class="node '+k+'">'+rect(cx-55,13,110,38)+text(cx,37,names[k]||'Entry','title','middle')+
          line('M'+cx+' 51V'+(height-12),'dashed')+'</g>';
      }
      for(const [i,g] of effects.entries()){
        const y=114+i*94,k=types[g.type]||'ext',cx=x(lanes.indexOf(k)),active=g.index===index;
        const op=route(g)+' · '+[...new Set(g.effects.map(e=>e.kind))].join(' · ');
        const label=target(g);
        if(active||g.index<index)focus=y;
        out+=button(g.index,op+' · '+label,rect(15,y-49,602,80,'band')+
          text(31,y-25,loc(g.index),'meta')+text(100,y-25,cut(label,58),'title')+
          arrows(g,84,cx,y,active,true)+
          text(100,y+20,cut(op,60),'meta'),style(g,active));
      }
      return {out,height,focus};
    }
    const result=mode==='data'?data():mode==='effects'?calls():control();
    if(result.message)return '<p class="empty">'+esc(result.message)+'</p>';
    return '<svg xmlns="http://www.w3.org/2000/svg" class="flow" aria-label="'+mode+' diagram" data-focus="'+(result.focus||0)+'" viewBox="0 0 632 '+result.height+'">'+result.out+'</svg>';
  }
})();
