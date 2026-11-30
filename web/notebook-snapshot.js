// Shared renderer for direct notebook snapshots and notebook results nested in code mode.
const DTNotebook={mount(root,d,options={}){
 const el=(tag,text,parent=root)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;parent.append(n);return n;};
 const link=(label,url,parent=root)=>{try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return;const a=el('a',label,parent);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';return a;}catch{}};
 const header=el('header');el('h1',d.title||d.definition?.title||d.id||'Notebook',header);
 el('p',d.notRun?(options.onRun?'Saved definition · not run. Choose a cell or run all.':'Saved definition · not run. Open the editor to execute cells.'):`${d.execution||'Recorded'} · ${d.verdict||'query results'}${d.at?' · '+d.at:''}`,header);
 if(d.definition?.report||d.definition?.description)el('p',d.definition.report||d.definition.description);
 const nav=el('p');link('Open notebook editor',d.url,nav);if(d.sourceView){el('span',' · ',nav);link('All retained evidence (JSON)',d.sourceView,nav);}
 el('p',`Revision: ${d.revision||'unspecified'}${d.run?' · Run: '+d.run:''}`);
 if(d.checks?.length){el('h2','Checks');const out=el('div');dt.table(out,d.checks);}
 if(d.gaps?.length){el('h2','Coverage and assumptions');const list=el('ul');for(const gap of d.gaps)el('li',gap,list);}
 const editors=new Map();let params,runtime,actions;
 const run=async(mode,cell)=>{try{const definition=JSON.parse(JSON.stringify(d.definition));for(const c of definition.cells){const editor=editors.get(c.id);if(editor){if(definition.db)c.sql=editor.value;else c.arguments=JSON.parse(editor.value);}}const args={mode,cell,definition,params:JSON.parse(params.value),runtime:JSON.parse(runtime?.value||'{}'),allow_actions:actions?.checked===true};if(runtime)runtime.value='{}';await options.onRun(args);}catch(e){if(options.onError)options.onError(e.message);else globalThis.alert?.(e.message);}};
 if(options.onRun&&d.definition){const controls=el('div');const label=el('label','Input values (JSON)',controls);params=el('textarea',undefined,label);params.value=JSON.stringify(d.params||Object.fromEntries(Object.entries(d.definition.inputs||{}).filter(([,v])=>v.default!==undefined).map(([k,v])=>[k,v.default])),null,2);params.setAttribute('aria-label','Notebook input values');
 if(!d.definition.db){const permission=el('label',undefined,controls);actions=el('input',undefined,permission);actions.type='checkbox';el('span',' Authorize UI replay and API writes for this run',permission);const secrets=el('details',undefined,controls);el('summary','Runtime-only credentials or form values',secrets);runtime=el('textarea',undefined,secrets);runtime.value='{}';runtime.setAttribute('aria-label','Runtime-only values');}
 const button=el('button','Run all cells',controls);button.onclick=()=>run('all');el('p','Running saves edited code as a new revision. Changed code or inputs clear previous execution state. Ctrl/⌘ + Enter runs the focused cell; Shift + Enter runs it and selects the next cell.',controls);
 }else{const replay=d.replayUrl||(typeof META!=='undefined'&&META.view==='notebook'&&META.id?META.publicUrl+'/play/'+META.id:undefined);link('Replay notebook · run and edit cells',replay);}
 const cells=options.onRun?(d.definition?.cells||[]).map(def=>(d.cells||[]).find(c=>c.id===def.id)||{...def,notRun:true}):d.notRun?(d.definition?.cells||[]):d.cells||[];
 for(const c of cells){
  const section=el('section');section.style.cssText='margin-block:28px;min-width:0';const def=d.definition?.cells?.find(x=>x.id===c.id)||c;
  el('h2',def.title||c.title||c.id,section);if(def.description)el('p',def.description,section);
  if(options.onRun){const label=el('label',d.definition.db?'SQL':'Cell arguments (JSON)',section),editor=el('textarea',undefined,label);editor.value=d.definition.db?def.sql:JSON.stringify(def.arguments,null,2);editor.setAttribute('aria-label',(def.title||c.id)+' code');editor.dataset.cellId=c.id;editors.set(c.id,editor);const controls=el('div',undefined,section);controls.className='replay-actions';const one=el('button','Run cell',controls);one.onclick=()=>run('cell',c.id);const onward=el('button','Run from here',controls);onward.onclick=()=>run('from',c.id);editor.onkeydown=async e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey||e.shiftKey)){e.preventDefault();await run('cell',c.id);if(e.shiftKey){const list=[...root.querySelectorAll('textarea[data-cell-id]')],index=list.findIndex(x=>x.dataset.cellId===c.id);list[index+1]?.focus();}}};}
  if(d.notRun||c.notRun){el('p',`${c.kind||'pg'} · not run`,section);if(options.onRun)continue;const pre=el('pre',JSON.stringify(c.arguments||{sql:c.sql,params:c.params},null,2),section);pre.style.overflow='auto';continue;}
  if(c.reused)el('p','Reused earlier observation from run '+(c.fromRun||d.base_run)+'. This cell was not freshly executed.',section);
  const data=c.data,rows=c.rows||data?.rows||data?.hits?.hits?.map(x=>x._source||x),total=c.reportedTotal??c.total;
  el('p',`${c.kind||'pg'} · ${c.status|| (c.error?'failed':'recorded')} · ${Array.isArray(rows)?rows.length+' retained rows':'retained cell evidence'} · upstream coverage ${c.complete===true?'complete':c.complete===false?'partial / truncated':'unknown'}${total!==undefined?' · upstream total '+total:''}`,section);
  if(c.error)el('pre',typeof c.error==='string'?c.error:JSON.stringify(c.error),section);
  if(data?.response){el('p',`HTTP ${data.response.status??'unknown'} · ${data.request?.method||'request'} ${data.request?.url||''}`,section);dt.json(el('div',undefined,section),data.response.body,{open:2});}
  if(data?.state)dt.json(el('div',undefined,section),data.state,{open:2});
  if(Array.isArray(rows)){
   const table=el('div',undefined,section);dt.table(table,rows,{limit:200});
   if(rows.length>200){el('p',`Table preview: 200 of ${rows.length} retained rows.`,section);const all=el('button','Show all retained rows',section);all.onclick=()=>{dt.table(table,rows,{limit:rows.length});all.remove();};}
   const fields=[...new Set(rows.flatMap(r=>r&&typeof r==='object'?Object.keys(r):[]))].filter(k=>rows.some(r=>typeof r?.[k]==='number'));
   if(fields.length){const label=el('label','Chart numeric field: ',section),select=el('select',undefined,label);for(const k of fields){const o=el('option',k,select);o.value=k;}const chart=el('div',undefined,section);chart.style.overflow='auto';
    const draw=()=>{chart.replaceChildren();const vals=rows.slice(0,50),key=select.value,max=Math.max(1,...vals.map(r=>Math.abs(Number(r?.[key])||0)));el('p',`Bar chart · ${key} · ${vals.length} of ${rows.length} retained rows (first 50 maximum)`,chart);const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox',`0 0 640 ${Math.max(28,vals.length*26)}`);svg.style.cssText='width:100%;min-width:320px;max-width:800px';svg.setAttribute('role','img');svg.setAttribute('aria-label',`${key} for first ${vals.length} retained rows`);chart.append(svg);vals.forEach((r,i)=>{const v=Number(r?.[key])||0,rect=document.createElementNS(svg.namespaceURI,'rect'),text=document.createElementNS(svg.namespaceURI,'text');rect.setAttribute('x',v<0?320-Math.abs(v)/max*280:320);rect.setAttribute('y',i*26+4);rect.setAttribute('width',Math.abs(v)/max*280);rect.setAttribute('height',16);rect.setAttribute('fill','var(--accent)');text.setAttribute('x',4);text.setAttribute('y',i*26+17);text.setAttribute('fill','var(--fg)');text.setAttribute('font-size',12);text.textContent=`Row ${i+1}: ${r?.[key]??'missing'}`;svg.append(rect,text);});};select.onchange=draw;draw();
   }
  }
  const details=el('details',undefined,section);el('summary','Cell evidence and execution metadata',details);dt.json(el('div',undefined,details),c,{open:1});
 }
 const details=el('details');el('summary','Inputs and reproducibility',details);dt.json(el('div',undefined,details),{id:d.id,run:d.run,revision:d.revision,params:d.params,selectedCells:d.selectedCells,reusedCells:d.reusedCells,omittedCells:d.omittedCells},{open:2});
}};
