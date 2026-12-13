const serviceOverview = (() => {
  const el = id => document.getElementById('ov'+id);
  const scope = () => adminRequestScope()+'|'+env();
  const family = kind => ({http:'REST',kafka:'Kafka',db:'Postgres',internal:'Libraries'})[kind.split('-')[0]] || kind;
  let current, version=0, rows=[], active, actions=[], progress='', busy=false;
  const call = async (name,args) => {
    const start=scope();
    let result;
    do {
      result=(await api('/api/tool/'+name,result?{...args,job:result.job}:args)).result;
      if (result.error) throw Error(result.error);
      if (result.state==='running') await new Promise(resolve=>setTimeout(resolve,700));
      if (start!==scope()) throw Error('Task or environment changed');
    } while (result.state==='running' && result.job);
    return result;
  };
  function reset(){
    current=null; version++; rows=[]; active=null;
    el('List').replaceChildren(); el('Detail').replaceChildren(); el('Status').textContent='';
  }
  function matches(r){
    const q=el('Search').value.toLowerCase().trim(), filter=el('Filter').value;
    if (q && !r.text.includes(q)) return false;
    if (filter==='Health issues') return !['Passing','Unknown'].includes(r.health.status);
    if (filter==='Index gaps') return !!(r.gaps.length || !r.index || r.error);
    if (filter==='Workspaces') return r.workspaces.length;
    return !filter || r.sites.some(s=>family(s.kind)===filter || filter==='Libraries'&&s.library);
  }
  function list(){
    const visible=rows.filter(matches);
    el('Status').textContent=visible.length+' of '+rows.length+' entries · '+progress;
    const pos=el('List').scrollTop;
    el('List').innerHTML=visible.map(r=>{
      const h=r.health;
      const label=r.error?'Scan failed':r.pending?'Scanning…':r.gaps.length?r.gaps.length+' gaps':r.index?'Indexed':r.passport?'Passport':'No index';
      return '<button class="ov-row" data-row="'+r.id+'" aria-pressed="'+(active===r)+'"><span><strong>'+esc(r.name)+'</strong><small>'+esc([r.service&&r.repo,label].filter(Boolean).join(' · '))+'</small></span>'+
        '<span class="ov-meta"><span class="ov-health" data-health="'+h.status+'">'+h.status+'</span><small>'+ (r.pending?'…':r.links.length+' links')+'</small></span></button>';
    }).join('') || '<p class="hint">No entries match. Check the environment, filters and index.</p>';
    el('List').scrollTop=pos;
  }
  function evidence(s){
    if (!s) return '';
    return '<small>'+esc([s.library?'Library candidate':'',s.source,s.service,s.db,s.cluster,s.repo,s.where,s.method].filter(Boolean).join(' · '))+'</small>';
  }
  function coverage(c){
    if (!c) return '';
    if (c.stale) return 'Source changed. Rerun to measure this checkout.';
    if (!c.available || !c.summary) return esc(c.state==='no_changes'?'No changed JVM lines':c.gaps?.join(' · ')||'Diff coverage unavailable');
    const s=c.summary;
    return esc([s.covered+'/'+s.executable+' changed executable lines',s.percent!=null?s.percent+'% lines':'',s.branchPercent!=null?s.branchPercent+'% branches':'',s.unknown?s.unknown+' unknown':'',c.firstGap?c.firstGap.path+':'+c.firstGap.line:'',...(c.gaps||[])].filter(Boolean).join(' · '));
  }
  function detail(){
    const r=active;
    if (!r) { el('Detail').replaceChildren(); return; }
    document.querySelector('#tab-overview .workspace-env').textContent=env();
    const w=r.workspaces.find(w=>w.id===r.selected), h=r.health;
    const selectable=r.workspaces.length>1;
    const open=actions.includes('workspace_open')&&r.repo;
    const run=actions.includes('test_run')&&(w||open&&!selectable);
    const disabled=busy?' disabled':'';
    const statuses=[h.status+(h.total?' '+h.passing+'/'+h.total:''),h.observedAt?'Observed '+new Date(h.observedAt).toLocaleString():'No health sample',
      r.index?'Code indexed':r.indexError?'Index failed':'No code index',r.passport?'Passport':'',r.changed?'Passport changed':'',r.pending?'Scanning…':r.joern?.length?'Joern × '+r.joern.length:'No matching Joern data'];
    el('Detail').innerHTML='<h3>'+esc(r.name)+'</h3><div>'+esc([r.repo,r.ref,r.sha?.slice(0,12)].filter(Boolean).join(' · '))+'</div><small>'+esc(statuses.filter(Boolean).join(' · '))+'</small>'+
      '<div class="ov-actions">'+(r.workspaces.length?'<select aria-label="Task workspace" id="ovWorkspace"'+disabled+'>'+(selectable?'<option value="">Select checkout</option>':'')+r.workspaces.map(x=>'<option value="'+esc(x.id)+'" '+(w===x?'selected':'')+'>'+esc(x.ref+' · '+x.id)+'</option>').join('')+'</select>':'')+
      (open&&!w?'<button data-op="open"'+disabled+'>Start workspace</button>':'')+
      (run?'<button data-op="test" class="ov-primary"'+disabled+'>'+(w?'Run tests':'Start workspace & run tests')+'</button>':'')+
      (w&&actions.includes('workspace_coverage')?'<button data-op="coverage"'+disabled+'>Diff coverage</button>':'')+'</div>'+
      '<div role="status" class="ov-result">'+esc(r.message||'')+(r.coverage?'<div>'+coverage(r.coverage)+'</div>':'')+'</div>'+
      (r.error||r.gaps.length?'<p class="ov-gap">'+esc(r.error||r.gaps.map(g=>String(g).replaceAll('-',' ')).join(' · '))+'</p>':'')+
      '<h4>Possible connections · '+r.links.length+'</h4>'+
      (r.links.map(l=>{
        const both=l.basis==='Shared writers';
        return '<div class="ov-link"><b>'+l.kind+'</b><div><button data-row="'+l.other+'">'+(both?'↔':l.direction==='out'?'→':'←')+' '+esc(rows[l.other].name)+'</button> '+esc((l.site||l.peer).target)+
          '<small>'+esc(l.basis)+'</small>'+evidence(l.site)+evidence(l.peer)+'</div></div>';
      }).join('')||'<p class="hint">'+(r.pending?'Checking indexed boundaries…':'No matching peers in the loaded evidence.')+'</p>')+
      '<h4>Boundary sites · '+r.sites.length+'</h4>'+r.sites.map(s=>'<div class="ov-link"><b>'+esc(s.kind)+'</b><div>'+esc(s.target)+evidence(s)+'</div></div>').join('');
  }
  async function act(op){
    if (busy||!active) return;
    const r=active, v=version;
    busy=true; el('Reload').disabled=true;
    try {
      if (!r.selected || op==='open') {
        r.message='Opening checkout…'; detail();
        const [project,repo]=r.repo.split('/');
        const w=await call('workspace_open',{project,repo,env:env(),libraries:true,...(r.ref?{ref:r.ref}:{})});
        if (v!==version) return;
        if (!w.id) throw Error('Workspace unavailable');
        r.workspaces=[w,...r.workspaces.filter(x=>x.id!==w.id)]; r.selected=w.id;
        r.message='Workspace ready · '+w.id;
      }
      if (op==='test') {
        r.message='Running full build with diff coverage…';r.coverage=null;detail();
        const result=await call('test_run',{workspace:r.selected,mode:'build',scope:'all',coverage:true});
        r.message=[result.counts?result.counts.passed+'/'+result.counts.tests+' tests · '+result.outcome:result.outcome,result.reason,result.ms!=null?dur(result.ms):'',result.failures?.[0]?.message,result.hints?.[0]].filter(Boolean).join(' · ');
        r.coverage=result.coverage || {state:'unavailable'};
      } else if (op==='coverage') {
        r.message='Loading retained coverage…';detail();
        r.coverage=await call('workspace_coverage',{workspace:r.selected});
        r.message='Retained diff coverage';
      }
    } catch (e) {r.message=e.message;}
    finally {busy=false;el('Reload').disabled=false;list();detail();}
  }
  async function load(){
    reset();current=scope();
    const v=version;
    el('Status').textContent='Reading catalog…';
    try {
      const data=await api('/api/admin/overview?env='+encodeURIComponent(env()));
      if(v!==version)return;
      actions=data.actions;
      rows=data.rows.map((r,id)=>({...r,id,sites:[],links:[],gaps:[],text:[r.name,r.repo].join(' ').toLowerCase(),
        selected:r.workspaces.length===1?r.workspaces[0].id:null,pending:!!(r.index||r.passport)&&actions.includes('service_boundaries')}));
      const queue=rows.filter(r=>r.pending), total=queue.length;
      let done=0;
      active=rows.find(matches);progress=total?'Reading boundaries…':'No indexed boundaries available';list();detail();
      async function scan(){
        while(queue.length && v===version){
          const r=queue.shift();
          try{
            const args={env:data.env,limit:100,...(r.passport?{service:r.service}:{repo:r.index})};
            let page;
            do {
              page=await call('service_boundaries',args);
              if(v!==version)return;
              r.joern=page.joern;r.gaps=page.gaps;
              const libs=new Set(page.revisions.slice(1).map(i=>i.repo));
              for (const site of page.items) {
                r.sites.push({...site,library:libs.has(site.repo)});
                r.text+=' '+[site.kind,site.target,site.repo,site.where].join(' ').toLowerCase();
              }
              args.offset=page.nextOffset;args.snapshot=page.snapshot;
            }while(page.nextOffset!=null);
          }catch(e){r.error=e.message;}
          if(v!==version)return;
          r.pending=false;done++;
          if(done===total || done%10===0){
            overviewLinks(rows);if(!active||!matches(active))active=rows.find(matches);progress=done+'/'+total+' inventories checked · static matches only';list();detail();
          }
        }
      }
      await Promise.all([scan(),scan()]);
    }catch(e){if(v===version)el('Status').textContent=e.message;}
  }
  el('Reload').onclick=load;
  el('Search').oninput=el('Filter').onchange=()=>{if(!active||!matches(active))active=rows.find(matches);list();detail();};
  el('List').parentElement.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    if(button.dataset.op)return act(button.dataset.op);
    if(button.dataset.row!==undefined){
      active=rows[Number(button.dataset.row)];
      if(!matches(active)){el('Search').value='';el('Filter').value='';}
      list();detail();el('Detail').scrollTop=0;
      el('List').querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
      if(innerWidth<900)el('Detail').scrollIntoView({block:'start'});
    }
  });
  el('Detail').addEventListener('change',e=>{
    if(e.target.id==='ovWorkspace'){active.selected=e.target.value;active.coverage=null;active.message='';detail();}
  });
  return {load,reset,ensure(){if(current!==scope())load();}};
})();
