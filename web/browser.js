'use strict';
const $=id=>document.getElementById(id);
const query=new URLSearchParams(location.search);
const scope={story:query.get('story')||'default'};
if(query.get('principal'))scope.principal=query.get('principal');
const headers={'content-type':'application/json','x-dt-story':scope.story,...(scope.principal?{'x-dt-principal':scope.principal}:{})};
const local=(path,params={})=>path+'?'+new URLSearchParams({...scope,...params});
$('api').href=local('/api-client');
let session=query.get('session'),saved=query.get('saved'),model,panel='fields',selected,interactive=false,busy=false;
function status(message,error=false){
  $('status').textContent=message;
  $('status').className=error?'error':'';
}
async function call(name,args){
  const res=await fetch('/api/tool/'+name,{method:'POST',headers,body:JSON.stringify(args)});
  const data=await res.json();
  if(!res.ok)throw Error(data.error?.message||data.error||'Tool failed');
  return data.result;
}
async function run(fn){
  if(busy)return;
  busy=true;
  document.body.setAttribute('aria-busy','true');
  status('Working…');
  try{await fn();}catch(e){status(e.message,true);}
  finally{busy=false;document.body.removeAttribute('aria-busy');}
}
function node(parent,tag,text,cls){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}
function button(parent,text,fn,cls){
  const el=node(parent,'button',text,cls);
  el.onclick=fn;
  return el;
}
function link(parent,label,href){
  const a=node(parent,'a',label);
  a.href=href;a.target='_blank';a.rel='noopener noreferrer';
  return a;
}
function mode(active){
  interactive=active;
  $('keyboard').hidden=!active;
  $('boxes').hidden=active;
  $('screen').classList.toggle('live',active);
  $('interact').setAttribute('aria-pressed',active);
  $('inspect').setAttribute('aria-pressed',!active);
}
function choose(field){
  selected=field;
  show('fields');
  document.querySelectorAll('.box').forEach(el=>el.classList.toggle('active',el.dataset.id===String(field?.id)));
  if(field&&matchMedia('(max-width:850px)').matches)$('panel').scrollIntoView({block:'nearest'});
}
function draw(){
  $('start').hidden=true;
  $('viewport').hidden=$('tools').hidden=false;
  $('url').value=model.url||'';
  $('screen').src='data:image/png;base64,'+model.image.data;
  $('download').href=$('screen').src;
  $('legend').hidden=!model.width;
  $('size').textContent=model.width?model.width+' × '+model.height:'';
  $('boxes').replaceChildren();
  for(const field of model.fields){
    const multi=field.matches.length>1||sources(field).length>1;
    const b=button($('boxes'),'',()=>choose(field),'box '+(multi?'many':field.matches.length?'one':'none'));
    b.dataset.id=field.id;
    b.title=field.text;
    b.setAttribute('aria-label','Inspect '+field.text);
    const [x,y,w,h]=field.rect;
    Object.assign(b.style,{left:x/model.width*100+'%',top:y/model.height*100+'%',width:w/model.width*100+'%',height:h/model.height*100+'%'});
  }
  selected=null;
  if(!model.width)mode(false);
  show(panel);
}
async function refresh(save=false){
  $('receipt').replaceChildren();
  $('state').textContent=saved?'Saved capture':'Isolated session';
  $('back').disabled=$('refresh').disabled=!session;
  $('close').hidden=!session;
  for(const id of ['interact','up','down','save','add','apply','clear'])$(id).disabled=!session;
  model=await call('api_browser_inspect',{...(saved?{saved}:{session}),image:true,save,details:true,limit:400});
  draw();
  const gaps=model.gaps.map(g=>g.kind);
  status([model.fields.length+' visible values',model.requests+' requests',model.rules.length+' rules',...new Set(gaps)].join(' · '));
  if(save){
    $('receipt').replaceChildren();
    link($('receipt'),'Open saved capture',local('/browser',{saved:model.screenshot.id}));
  }
}
async function navigate(url){
  if(session)await call('api_browser_action',{session,action:'navigate',args:{url}});
  else{
    const opened=await call('api_browser_open',{url});
    session=opened.session;saved=null;
    history.replaceState(null,'',local('/browser',{session}));
  }
  await refresh();
}
const act=(action,args={})=>run(async()=>{
  await call('api_browser_action',{session,action,args});
  await refresh();
});
const exchange=id=>model.network.find(e=>e.id===id);
const sources=field=>field.matches.flatMap(m=>exchange(m.exchange)?.handlers||[]);
function trace(field,match,article){
  run(async()=>{
    status('Joining the exchange to retained Joern and database evidence…');
    let r=await call('api_browser_trace',{url:model.url,exchange:match.exchange,pointer:match.pointer,saved:model.screenshot?.id||model.saved,...(query.get('env')?{env:query.get('env')}:{})});
    while(r.state==='running')r=await call('ui_trace',{job:r.job,waitMs:1500});
    if(!r.workbench)throw Error(r.error||'Trace unavailable');
    article.querySelector('.trace-result')?.remove();
    const result=node(article,'div',null,'trace-result');
    const sql=r.executedSql;
    if(sql){
      const evidence=node(result,'div',null,'sql-evidence');
      node(evidence,'h3','Executed SQL');
      node(evidence,'p',sql.responsePointer+' → '+sql.table+'.'+sql.column);
      node(evidence,'pre',sql.statement);
      node(evidence,'code',sql.parameters);
      node(evidence,'p','Joern · '+sql.file+':'+sql.line+' · '+sql.call);
      node(evidence,'p',sql.file+':'+sql.readLine+' · '+sql.readCall);
      node(evidence,'small','PostgreSQL request ID '+sql.requestId);
    }
    link(result,'Open database trace for '+field.text,local('/ui-trace',{result:r.view.split('/').pop(),...(sql?{node:sql.node}:{})}));
    const count=(n,label)=>n+' '+label+(n===1?'':'s');
    status([count(r.counts.services,'service'),count(r.counts.tables,'table'),sql?'Statement verified in PostgreSQL log':count(r.gapsTotal,'evidence gap')].join(' · '));
    result.scrollIntoView({block:'nearest'});
  });
}
function request(parent,e,match){
  const article=node(parent,'article');
  if(match)node(article,'code',(match.pointer||'JSON root')+' · '+match.via);
  node(article,'strong',(e.mock?'Mock · ':'')+e.method+' '+(e.status||'pending / failed'));
  node(article,'div',e.url,'mono');
  for(const h of e.handlers){
    node(article,'p',h.service+' · '+(h.handler||'handler unknown'));
    node(article,'div',h.where,'muted');
  }
  if(!e.handlers.length)node(article,'p','No cached handler match.','muted');
  if(e.gaps.length)node(article,'p',e.gaps.join(', '),'muted');
  const row=node(article,'div',null,'row');
  link(row,'Inspect exchange',local('/api-client',{exchange:e.id}));
  if(match&&model.url)button(row,'Trace to database',()=>trace(selected,match,article),'primary');
  if(session&&e.body==='json'&& !e.url.includes('{{'))button(row,'Edit as mock',()=>run(async()=>{
    const full=await call('api_exchange_get',{exchange:e.id});
    addRule({method:e.method,url:e.url,status:e.status,json:full.response.body.value});
    status('Review the sanitized JSON. Replace any redacted values with test data.');
  }));
}
function listFields(out){
  if(selected){
    button(out,'All fields',()=>choose(null));
    node(out,'h3',selected.text);
    node(out,'p',selected.matches.length?'Value matches suggest possible sources. Check the exchange before tracing.':'No matching JSON scalar. Check Network for missing bodies or transformed data.','muted');
    for(const m of selected.matches)request(out,exchange(m.exchange),m);
    if(selected.more)node(out,'p','Only the first eight matches are shown.');
    return;
  }
  const filter=node(out,'input');filter.id='filter';filter.placeholder='Filter by value, path or service';filter.setAttribute('aria-label',filter.placeholder);
  const rows=node(out,'div');
  filter.oninput=()=>{
    rows.replaceChildren();
    for(const f of model.fields){
      const names=[...new Set(sources(f).map(h=>h.service))];
      const hint=names.join(', ')||f.matches[0]?.pointer||'Unmatched';
      if(![f.text,hint,...f.matches.map(m=>m.pointer)].join(' ').toLowerCase().includes(filter.value.toLowerCase()))continue;
      const b=button(rows,f.text,()=>choose(f),'item');
      node(b,'small',hint);
    }
    if(!rows.childElementCount)node(rows,'p','No visible fields match.');
  };
  filter.oninput();
}
function show(next){
  panel=next;
  document.querySelectorAll('[data-panel]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.panel===panel));
  const out=$('panel');
  out.replaceChildren();
  out.parentElement.scrollTop=0;
  $('editor').hidden=panel!=='mocks';
  if(!model){$('editor').hidden=true;node(out,'p','Open a page to see inspection results.','muted');return;}
  if(panel==='fields')listFields(out);
  if(panel==='network'){
    node(out,'h2',model.requests+' captured requests');
    for(const e of model.network.slice().reverse())request(out,e);
  }
  if(panel==='map'){
    const a=link(out,'Download URL map','data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(model.pages,null,2)));
    a.download='url-map.json';
    for(const p of model.pages.slice().reverse()){
      const article=node(out,'article');
      node(article,'strong',p.url);
      node(article,'p',p.services.join(', ')||'No service match','muted');
      for(const url of p.links)button(article,url,()=>run(()=>navigate(url)),'item');
    }
  }
  if(panel==='mocks'){
    for(const rule of model.rules)node(out,'p',rule.method+' '+rule.url+' · '+(rule.block?'blocked':rule.status)+' · '+(rule.hits??'unknown')+' hits');
    if(model.rules.length)node(out,'p','Applying replaces every active rule. Drafts are local to this tab.','muted');
  }
}
function addRule(rule){
  const rules=JSON.parse($('rules').value);
  const i=rules.findIndex(r=>r.method===rule.method&&r.url===rule.url);
  if(i<0)rules.push(rule);else rules[i]=rule;
  $('rules').value=JSON.stringify(rules,null,2);
  show('mocks');
}
function apply(clear){
  run(async()=>{
    const rules=clear?[]:JSON.parse($('rules').value);
    const r=await call('api_browser_mock',{session,rules});
    if(clear)$('rules').value='[]';
    model.rules=r.rules.map(rule=>({...rule,hits:0}));
    show('mocks');status(r.active+(r.active===1?' rule':' rules')+' active. Use Go or repeat the page action.');
  });
}
$('apply').onclick=()=>apply(false);
$('clear').onclick=()=>apply(true);
$('add').onclick=()=>run(async()=>{
  addRule({method:'GET',url:new URL('/api/example',model.url).href,status:200,json:{}});
  status('Edit the URL and JSON, then apply.');
});
$('address').onsubmit=e=>{e.preventDefault();run(()=>navigate($('url').value));};
$('back').onclick=()=>act('navigate_back');
$('refresh').onclick=()=>run(()=>refresh());
$('save').onclick=()=>run(()=>refresh(true));
$('close').onclick=()=>run(async()=>{await call('api_browser_close',{session});location.replace(local('/browser'));});
$('inspect').onclick=()=>mode(false);
$('interact').onclick=()=>mode(true);
$('screen').onclick=e=>{
  if(!interactive||busy)return;
  const r=e.target.getBoundingClientRect();
  act('point',{x:Math.floor((e.clientX-r.left)*model.width/r.width),y:Math.floor((e.clientY-r.top)*model.height/r.height)});
};
$('keyboard').onsubmit=e=>{
  e.preventDefault();
  const text=$('typing').value;$('typing').value='';
  if(text)act('insert',{text});
};
for(const b of document.querySelectorAll('[data-key]'))b.onclick=()=>act('press_key',{key:b.dataset.key});
$('up').onclick=()=>act('scroll',{delta:-600});
$('down').onclick=()=>act('scroll',{delta:600});
for(const b of document.querySelectorAll('[data-panel]'))b.onclick=()=>show(b.dataset.panel);
if(session||saved)run(()=>refresh());else show('fields');
