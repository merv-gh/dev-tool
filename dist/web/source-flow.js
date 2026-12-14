// One occurrence per retained step. Only contiguous runs may share a frame.
(function (root) {
  'use strict';
  function describe(n) {
    const b=n.boundary||{}, type=String(n.portType||b.kind||n.kind||'').toLowerCase();
    const kind=/kafka|topic/.test(type)?'Kafka':/^(db-|pg-|table|postgres|function)/.test(type)?'Postgres':
      /http|rest|^api$/.test(type)?'REST':n.kind==='port'||n.boundary?'Boundary':n.service?'Service':n.library?'Library':'Repository';
    const boundary=!['Repository','Service','Library'].includes(kind);
    const label=boundary ? b.topic || b.pattern || b.topicExpression || (b.defaultTopic?'Default topic':b.operation) || [b.method,b.path||b.pathExpression].filter(Boolean).join(' ') ||
      [b.schema||n.schema,b.table||(type==='table'?n.name:null)].filter(Boolean).join('.') || b.target || n.evidence?.code || n.name || n.code || kind :
      n.service || n.repo?.split('/').pop() || 'Unresolved source';
    const file=n.file?.split('/').pop(), owner=n.owner?.split('.').pop() || file?.replace(/\.[^.]*$/,'');
    const title=n.code || n.expression || (boundary?label:n.name) || n.signature || n.label || n.kind || 'Step';
    return {kind,label,boundary,owner:owner||n.name||'Source step',title};
  }
  function runs(nodes) {
    const groups=[];
    nodes.forEach((node,i)=>{
      const d=describe(node), key=JSON.stringify([d.kind,d.label,node.repo,node.sha||node.revision,node.analysisId]);
      let g=groups.at(-1);
      if(!g || g.key!==key || d.boundary){
        g={...d,key,start:i,classes:[]};groups.push(g);
      }
      const clsKey=JSON.stringify([node.file,node.owner,d.owner]);
      let c=g.classes.at(-1);
      if(!c||c.key!==clsKey){c={key:clsKey,start:i,label:d.owner};g.classes.push(c);}
      c.end=g.end=i;
    });
    return groups;
  }
  function safe(url){
    try{const u=new URL(url);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return u.href;}catch{}
  }
  function links(n,meta={}){
    const sha=n.sha||n.revision, base=safe(meta.bitbucketUrl), file=n.file, line=Number(n.line);
    const result=[], direct=safe(n.sourceUrl)||safe(n.url);
    if(direct)result.push(['Open source',direct]);
    const valid=s=>typeof s==='string' && !/[\\\x00-\x1f]/.test(s) && s.split('/').every(p=>p&&p!=='.'&&p!=='..');
    const found=valid(file)&&file!=='<external>', repo=n.repo?.split('/');
    if(!direct && base && !n.workspace && !n.revisionKey?.startsWith('work/') && repo?.length===2 &&
        valid(n.repo) && /^[a-f0-9]{40}$/i.test(sha)){
      const [project,slug]=repo.map(encodeURIComponent);
      const url=new URL(base);url.search='';url.hash='';
      url.pathname=url.pathname.replace(/\/$/,'')+'/projects/'+project+'/repos/'+slug+'/browse'+
        (found?'/'+file.split('/').map(encodeURIComponent).join('/'):'');
      url.searchParams.set('at',sha);
      if(found&&Number.isInteger(line)&&line>0)url.hash=line;
      result.push([found?'Open in Bitbucket':'Open repository',url.href]);
    }
    const server=safe(meta.publicUrl);
    if(server&&n.revisionKey&&found&&!n.workspace&&!n.revisionKey.startsWith('work/')&&n.revisionKey!==sha){
      const from=Number.isInteger(line)&&line>0?line:1;
      const args={repo:n.revisionKey,path:file,from,to:Math.max(from,Number(n.endLine)||from)};
      result.push(['Prepare source read',new URL('/admin#workbench?'+new URLSearchParams({tool:'code_read',args:JSON.stringify(args),...(meta.story?{story:meta.story}:{})}),server).href]);
    }
    return result;
  }

  // Show one shortest control/call route per reachable effect or exit.
  // Never connect a dependency edge as though it were a control transfer.
  function routes(map,entry){
    const states=new Map(map.nodes.map(n=>[n.id,n])),out=new Map(),ports=new Map((map.ports||[]).map(p=>[p.id,p]));
    const methods=new Map(map.methods.map(m=>[m.id,m]));
    for(const e of map.edges)if(['call','control'].includes(e.kind)&&states.has(e.to)){
      if(!out.has(e.from))out.set(e.from,[]);
      out.get(e.from).push(e);
    }
    if(!states.has(entry))return [];
    const ingress=(states.get(entry).ports||[]).map(k=>ports.get(k)).filter(p=>p&&['http-ingress','kafka-consume','scheduled'].includes(p.portType));
    const queue=[entry],prev=new Map([[entry,null]]),depths=new Map([[entry,0]]),paths=[];
    for(const id of queue){
      const n=states.get(id);
      const effects=(n.ports||[]).map(k=>ports.get(k)).filter(p=>p&&!['http-ingress','kafka-consume','scheduled'].includes(p.portType));
      if(effects.length||n.exit||['exit','throw','return'].includes(n.kind)){
        const nodes=[];
        for(let key=id;key!=null;key=prev.get(key)){
          const s=states.get(key),m=methods.get(s.method);
          nodes.push({...s,owner:m?.owner,name:m?.name,callDepth:depths.get(key)});
        }
        nodes.reverse();
        for(const port of effects.length?effects:[null]){
          const end=port?describe(port).label:n.code||n.kind;
          // Multiple ingress annotations are alternatives, never consecutive hops.
          const route=port?[...nodes,port]:nodes;
          paths.push({entryAlternatives:ingress.length>1?ingress:undefined,nodes:ingress.length===1?[ingress[0],...route]:route,label:end,proof:{status:'Static control / call route'},effect:!!port});
        }
      }
      for(const {to,kind} of out.get(id)||[])if(!prev.has(to)){
        prev.set(to,id);depths.set(to,depths.get(id)+Number(kind==='call'));queue.push(to);
      }
    }
    return paths.sort((a,b)=>Number(b.effect)-Number(a.effect));
  }

  // Only count retained calls. An ordered value slice is not a call stack.
  function nesting(path){
    let depth=0;
    const calls=new Set(['call','signature-call','virtual-dispatch','exact-library-call','call-target']);
    return path.nodes.map((n,i)=>{
      const edge=path.edges?.[i-1];
      if(edge?.kind?.endsWith('-transport'))depth=0;
      if(calls.has(edge?.kind))depth++;
      if(Number.isInteger(n.callDepth))return n.callDepth;
      return path.kind==='call-reachability' && path.edges?.length===path.nodes.length-1 ? depth : null;
    });
  }

  // Keep alternative annotations out of the numbered native CPG steps.
  function endpoints(anchor,ports,meta,side){
    const row=document.createElement('div');
    row.className='sf-endpoints';
    if(side)row.append(side+' · ');
    for(const [key,title] of [['from','Source'],['to','Sink']]){
      if(!ports[key]?.length)continue;
      const group=document.createElement('div');
      group.append(title+' · ');
      ports[key].forEach((port,i)=>{
        if(i)group.append(' or ');
        const d=describe(port),url=links(port,meta)[0]?.[1];
        const node=document.createElement(url?'a':'strong');
        node.textContent=d.kind+' · '+d.label;
        node.title=[port.portType,port.repo,port.file,port.line].filter(Boolean).join(' · ');
        if(url){node.href=url;node.target='_blank';node.rel='noopener noreferrer';}
        group.append(node);
      });
      row.append(group);
    }
    anchor.after(row);
  }
  function mount(host,paths,{meta=root.META||{},onStep,initial=0}={}){
    paths=paths.filter(p=>p?.nodes?.length);
    host.replaceChildren();host.hidden=!paths.length;
    if(!paths.length)return;
    const el=(tag,cls,text)=>{const a=document.createElement(tag);a.className=cls;if(text!=null)a.textContent=text;return a;};
    const button=(title,fn,cls='')=>{const b=el('button',cls,title);b.type='button';b.onclick=fn;return b;};
    const box=el('section','sf'),bar=el('div','sf-bar'),levels=el('div','sf-levels');
    const index=el('nav','sf-index');index.setAttribute('aria-label','Full path overview');
    const chart=el('div','sf-chart'), track=el('div','sf-track'), info=el('div','sf-info'), note=el('div','sf-note');
    const select=el('select','sf-select');
    select.setAttribute('aria-label','Path to inspect');
    paths.forEach((p,i)=>{
      const end=describe(p.nodes.at(-1)),title=String(p.label||end.title);
      const option=el('option','',(i+1)+' · '+title.slice(0,86));option.value=i;select.append(option);
    });
    const caption=el('strong','sf-caption','Source  →  Sink');
    bar.append(caption);if(paths.length>1)bar.append(select);
    const overview=el('div','sf-overview'),bars=el('div','sf-bars'),slider=el('input','sf-slider');
    slider.type='range';slider.min=1;slider.setAttribute('aria-label','Jump to path step');
    const first=button('Source',()=>step(0)),last=button('Sink',()=>step(path.nodes.length-1));
    const scrub=el('div','sf-scrub');scrub.append(bars,slider);overview.append(first,scrub,last);
    bar.append(levels);chart.append(track);box.append(bar,overview,index,chart,info,note);host.append(box);
    if(paths[0].entryAlternatives)endpoints(bar,{from:paths[0].entryAlternatives},meta);
    chart.tabIndex=0;chart.setAttribute('aria-label','Source to sink in retained order');
    const open=new Set(),expanded=new Set();
    let path,groups,active,depths;
    const depthButtons=['Services','Classes','Steps'].map((name,i)=>{
      const b=button(name,()=>depth(i));levels.append(b);return b;
    });
    function depth(level){
      open.clear();expanded.clear();
      for(const g of groups)if(!g.boundary){
        if(level>0)open.add(g.start);
        if(level>1)for(const c of g.classes)expanded.add(c.start);
      }
      draw(level);reveal();
    }
    function load(){
      chart.scrollLeft=0;path=paths[select.selectedIndex<0?0:select.selectedIndex];groups=runs(path.nodes);
      active=path.nodes[initial]?initial:0;initial=0;
      note.textContent=[path.proof?.status||path.kind||'Static candidate',path.truncated?'Truncated path':'',
        path.boundaries?.length?'Declared boundary joins':'',path.nodes.length+' steps','Widths follow visible steps, not time'].filter(Boolean).join(' · ');
      depths=nesting(path);
      const maxDepth=depths.reduce((max,d)=>Math.max(max,d||0),0);
      overview.hidden=path.nodes.length<12;
      slider.max=path.nodes.length;bars.replaceChildren();
      if(!overview.hidden)for(const g of groups)for(let i=g.start;i<=g.end;i++){
        const bar=el('i','sf-col');bar.dataset.kind=g.kind;
        bar.style.height=maxDepth&&depths[i]!=null?20+80*depths[i]/maxDepth+'%':'100%';
        bars.append(bar);
      }
      index.replaceChildren();
      groups.forEach((g,j)=>{
        const title=(g.boundary?g.kind+' · ':'')+g.label;
        const b=button((g.start+1)+' · '+title,()=>step(g.start));
        b.title=title;index.append(b);
        if(j<groups.length-1)index.append(el('span','','→'));
      });
      depth(1);
    }
    function reveal(){
      const frame=track.querySelector('[aria-current=true]');
      if(!frame)return;
      const a=frame.getBoundingClientRect(),b=chart.getBoundingClientRect();
      if(a.left<b.left||a.right>b.right)chart.scrollLeft+=a.left-b.left-(b.width-a.width)/2;
    }
    function inspect(i,notify=true){
      active=i;
      slider.value=i+1;
      const n=path.nodes[i],d=describe(n),actions=el('div','sf-actions');
      const prev=button('←',()=>step(i-1)),next=button('→',()=>step(i+1));
      prev.disabled=!i;next.disabled=i===path.nodes.length-1;
      prev.setAttribute('aria-label','Previous step');next.setAttribute('aria-label','Next step');
      actions.append(prev,el('span','', (i+1)+' / '+path.nodes.length),next);
      slider.setAttribute('aria-valuetext','Step '+(i+1)+' of '+path.nodes.length+' · '+d.title);
      const buttons=index.querySelectorAll('button'),group=groups.findIndex(g=>i<=g.end);
      index.querySelector('[aria-current]')?.removeAttribute('aria-current');
      const current=buttons[group];
      current.setAttribute('aria-current','step');
      if(!index.hidden){
        const r=current.getBoundingClientRect(),nav=index.getBoundingClientRect();
        if(r.top<nav.top||r.bottom>nav.bottom)index.scrollTop+=r.top-nav.top;
      }
      const content=el('div','sf-inspected');
      content.append(el('code','',d.title),el('small','',[depths[i]!=null?'Call depth '+depths[i]:null,n.repo,n.file&&n.file+(n.line?':'+n.line:'')].filter(Boolean).join(' · ')));
      const urls=el('div','sf-links');
      for(const [name,url] of links(n,meta)){
        const a=el('a','',name+' ↗');a.href=url;a.target='_blank';a.rel='noopener noreferrer';urls.append(a);
      }
      info.replaceChildren(actions,content,urls);
      if(notify)onStep?.(n,i,path);
    }
    function step(i){
      if(i<0||i>=path.nodes.length)return;
      const g=groups.find(g=>i<=g.end),c=g.classes.find(c=>i<=c.end);
      const visible=g.boundary||open.has(g.start)&&expanded.has(c.start);
      if(!g.boundary){open.add(g.start);expanded.add(c.start);}
      const keyboard=info.contains(document.activeElement)?document.activeElement.getAttribute('aria-label'):null;
      if(visible){
        track.querySelector('[aria-current]')?.removeAttribute('aria-current');
        track.querySelector('[data-frame="'+(g.boundary?'group':'step')+'-'+i+'"]').setAttribute('aria-current','true');
        inspect(i,false);
      }else{active=i;draw();}
      reveal();onStep?.(path.nodes[i],i,path);
      if(keyboard)info.querySelectorAll('button').forEach(b=>{if(b.getAttribute('aria-label')===keyboard)b.focus({preventScroll:true});});
    }
    function draw(level){
      if(level===undefined){
        const branches=groups.filter(g=>!g.boundary);
        if(!open.size)level=0;
        else if(branches.every(g=>open.has(g.start))){
          if(!expanded.size)level=1;
          else if(branches.every(g=>g.classes.every(c=>expanded.has(c.start))))level=2;
        }
      }
      depthButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String(level===i)));
      track.replaceChildren();
      function frame(range,label,kicker,cls,set){
        const {start,end}=range,isOpen=set?.has(start);
        const b=button('',()=>{
          if(set){
            if(isOpen)set.delete(start);else set.add(start);
            if(active<start||active>end)active=start;
            draw();track.querySelector('[data-frame="'+cls+'-'+start+'"]').focus({preventScroll:true});reveal();
            onStep?.(path.nodes[active],active,path);
          }else step(start);
        },'sf-frame sf-'+cls);
        b.dataset.frame=cls+'-'+start;b.title=String(label);
        if(set)b.setAttribute('aria-expanded',String(isOpen));
        if(active>=start&&active<=end&&!isOpen)b.setAttribute('aria-current','true');
        if(kicker)b.append(el('span','sf-kicker',kicker));
        b.append(el('strong','',(set?(isOpen?'▾ ':'▸ '):'')+label));
        return b;
      }
      groups.forEach((g,j)=>{
        const col=el('div','sf-col'),children=el('div','sf-row');
        col.dataset.kind=g.kind;
        const count=g.end-g.start+1;
        col.append(frame(g,g.label,(j===0?'Source · ':j===groups.length-1?'Sink · ':'')+g.kind+(count>1?' / '+count:''),'group',g.boundary?null:open));
        let slots=0;
        if(open.has(g.start)){
          for(const c of g.classes){
            const branch=el('div','sf-branch'),row=el('div','sf-row');
            branch.append(frame(c,c.label,'','class',expanded));
            const width=expanded.has(c.start)?c.end-c.start+1:1;
            if(expanded.has(c.start))for(let i=c.start;i<=c.end;i++){
              row.append(frame({start:i,end:i},describe(path.nodes[i]).title,'#'+(i+1)+(path.nodes[i].line?' · L'+path.nodes[i].line:''),'step'));
            }
            branch.style.flex=String(width);branch.append(row);children.append(branch);slots+=width;
          }
        }
        col.style.flex=String(slots||1);col.style.minWidth=(Math.max(1,slots)*120)+'px';
        col.append(children);track.append(col);
      });
      index.hidden=chart.scrollWidth<=chart.clientWidth;
      inspect(active,false);
    }
    slider.oninput=()=>step(Number(slider.value)-1);
    select.onchange=load;load();
    if(typeof ResizeObserver!=='undefined'){
      const resize=new ResizeObserver(()=>{index.hidden=chart.scrollWidth<=chart.clientWidth;});
      resize.observe(chart);
    }
    chart.onkeydown=e=>{
      if(['Home','End','ArrowRight','ArrowLeft'].includes(e.key)){
        e.preventDefault();step(e.key==='Home'?0:e.key==='End'?path.nodes.length-1:active+(e.key==='ArrowRight'?1:-1));chart.focus({preventScroll:true});
      }
    };
    return {select(i){
      if(!path.nodes[i]||active===i)return;
      active=i;draw();reveal();
    }};
  }
  function repositoryEffects(anchor,effects,meta,side=''){
    const section=document.createElement('section'),heading=document.createElement('h3');
    heading.textContent=[side,'Repository SQL candidates'].filter(Boolean).join(' · ');
    section.append(heading);
    for(const {portType,boundary,evidence} of effects){
      const row=document.createElement('details'),label=document.createElement('summary');
      label.textContent=[evidence.owner+'.'+evidence.method,portType,[boundary.schema,boundary.table].filter(Boolean).join('.'),evidence.origin,evidence.mapping?.naming].filter(Boolean).join(' → ');
      row.append(label);
      for(const src of [evidence,evidence.mapping].filter(Boolean)){
        const url=links(src,meta)[0]?.[1],link=document.createElement(url?'a':'span');
        link.textContent=[src.repo,src.file,src.line].join(' · ');
        if(url){link.href=url;link.target='_blank';link.rel='noopener noreferrer';}
        row.append(link,document.createElement('br'));
      }
      const code=document.createElement('pre');
      code.textContent=evidence.sql||'Derived from the entity mapping. Generated SQL and bound values are unknown.';
      row.append(code);section.append(row);
    }
    section.append('Static mapping only. Execution, parameter binding and affected rows are unverified.');
    anchor.after(section);
  }
  const api={endpoints,repositoryEffects,runs,describe,links,routes,nesting,mount};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.DTSourceFlow=api;
})(globalThis);
