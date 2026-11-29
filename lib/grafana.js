// Typed Grafana operations through pinned GCX; no shell, arbitrary CLI flags or ambient credentials.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const A=()=>require('./access'),C=()=>require('./config').getGrafana();
function url(value){const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('Grafana URL must be HTTP(S), without credentials, query or fragment');return u.href.replace(/\/$/,'');}
function uid(value){if(typeof value!=='string'||!/^[-a-zA-Z0-9_]{1,40}$/.test(value))throw Error('Grafana uid must contain 1–40 letters, digits, _ or -');return value;}
function redact(value,c=C()) {let text=String(value);for(const secret of [c.token,c.password].filter(Boolean))text=text.split(secret).join('[redacted]');return text;}
async function api(resource,{method='GET',body}={}){
 const c=C();if(!c.url)throw Error('Configure grafana.url (or DT_GRAFANA_URL) first');
 const server=url(c.url);if(!/^\/api\/(?:health$|search\?|dashboards\/(?:db$|uid\/[-\w]+$)|datasources(?:$|\/uid\/[-\w]+$)|ds\/query$|folders(?:$|\/[-\w]+$))/.test(resource))throw Error('Unsupported Grafana resource');
 if(!['GET','POST','PUT','DELETE'].includes(method))throw Error('Unsupported Grafana method');
 if(method!=='GET'&&resource!=='/api/ds/query')A().requireAdmin();
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-gcx-'));const file=path.join(dir,'config.json');
 const grafana={server,'org-id':c.orgId,...(c.token?{token:c.token,'auth-method':'token'}:{user:c.user,password:c.password,'auth-method':'basic'})};
 fs.writeFileSync(file,JSON.stringify({version:1,stacks:{dt:{grafana}},contexts:{dt:{stack:'dt'}},'current-context':'dt'}),{mode:0o600});
 const args=['api',resource,'--config',file,'--context','dt','--method',method,'--output','json','--no-color'];if(body!==undefined)args.push('--data','@-');
 try{return await new Promise((resolve,reject)=>{
  const signal=require('./execution').signal();let child,out='',err='',tooLarge=false;
  try{child=spawn(c.gcx,args,{cwd:dir,env:{PATH:process.env.PATH,HOME:dir,LANG:'C.UTF-8',GCX_AGENT_MODE:'true'},stdio:['pipe','pipe','pipe'],signal});}catch(e){reject(e);return;}
  require('./trace').child(child);
  const timer=setTimeout(()=>{child.kill('SIGKILL');},c.timeoutMs);timer.unref();
  const collect=(chunk,kind)=>{if(kind==='out')out+=chunk;else err+=chunk;if(Buffer.byteLength(out)+Buffer.byteLength(err)>20e6){tooLarge=true;child.kill('SIGKILL');}};
  child.stdout.on('data',b=>collect(b,'out'));child.stderr.on('data',b=>collect(b,'err'));child.stdin.on('error',()=>{});
  child.on('error',e=>{clearTimeout(timer);reject(Error('GCX could not run: '+redact(e.message,c)));});
  child.on('close',(code,signal)=>{clearTimeout(timer);if(code!==0||tooLarge)return reject(Error(tooLarge?'GCX output exceeds 20 MB':`GCX ${method} failed (${code??signal}): `+redact(err||out,c).slice(0,1600)));try{resolve(out.trim()?JSON.parse(out):{});}catch{reject(Error('GCX returned invalid JSON'));}});
  child.stdin.end(body===undefined?undefined:JSON.stringify(body));
 });}finally{fs.rmSync(dir,{recursive:true,force:true});}
}
function link(id){return url(C().publicUrl||C().url)+'/d/'+uid(id)+'?kiosk';}
function retain(name,value){const view=require('./results').saveTool(name,JSON.stringify(value));return {sourceView:view,read:{tool:'result_read',arguments:{id:view.split('/').pop(),all:true}}};}
async function dashboards(a={}){const rows=await api('/api/search?type=dash-db&limit=1000&query='+encodeURIComponent(a.q||'')+'&page='+(a.page||1));const retained=retain('grafana_dashboards',rows);return {total:rows.length,page:a.page||1,complete:rows.length<1000,...(rows.length===1000?{next:{tool:'grafana_dashboards',arguments:{q:a.q||'',page:(a.page||1)+1,all:!!a.all}}}:{}),...retained,output:{status:a.all?'all':rows.length>20?'part':'all',scope:'selected-page'},rows:(a.all?rows:rows.slice(0,20)).map(r=>({uid:r.uid,title:r.title,url:link(r.uid),folder:r.folderTitle}))};}
async function dashboard(a){
 const action=a.action||'get';if(action==='save'){
  A().requireAdmin();const d=a.dashboard;if(!d||typeof d!=='object'||!d.title)throw Error('dashboard.title is required');if(d.uid)uid(d.uid);
  // Updates use Grafana version concurrency checks; never silently overwrite.
  return api('/api/dashboards/db',{method:'POST',body:{dashboard:d,folderUid:a.folderUid||'',overwrite:false,message:a.message||'Updated by dev-tool'}});
 }
 const id=uid(a.uid);
 if(action==='delete'){A().requireAdmin();if(!Number.isInteger(a.expectedVersion))throw Error('Delete requires expectedVersion from grafana_dashboard get');const current=await api('/api/dashboards/uid/'+id);if(current.dashboard.version!==a.expectedVersion)throw Error('Dashboard version changed; read it again before deleting');return api('/api/dashboards/uid/'+id,{method:'DELETE'});}
 if(action!=='get')throw Error('action must be get, save or delete');
 const raw=await api('/api/dashboards/uid/'+id),d=raw.dashboard;const target=link(id);
 return {output:{status:a.all?'all':'part',scope:'grafana-response'},uid:id,title:d.title,version:d.version,url:target,...(C().embed?{view:target}:{}),embeddingEnabled:C().embed,panels:(d.panels||[]).map(p=>({id:p.id,title:p.title,type:p.type})),...retain('grafana_dashboard',raw),...(a.all?{dashboard:d,meta:raw.meta}:{})};
}
async function datasources(a){if(a.action==='save'){A().requireAdmin();if(!a.datasource?.uid||!a.datasource?.name||!a.datasource?.type)throw Error('datasource requires uid, name and type');const id=uid(a.datasource.uid);return api(a.update?'/api/datasources/uid/'+id:'/api/datasources',{method:a.update?'PUT':'POST',body:a.datasource});}if(a.action==='delete'){A().requireAdmin();return api('/api/datasources/uid/'+uid(a.uid),{method:'DELETE'});}const rows=await api('/api/datasources');return {output:{status:a.all?'all':'part',scope:'grafana-response'},total:rows.length,rows:a.all?rows:rows.map(r=>({uid:r.uid,name:r.name,type:r.type,isDefault:r.isDefault})),...retain('grafana_datasources',rows)};}
async function query(a){if(!Array.isArray(a.queries)||!a.queries.length)throw Error('queries must be a nonempty array of Grafana datasource queries');const result=await api('/api/ds/query',{method:'POST',body:{from:a.from||'now-1h',to:a.to||'now',queries:a.queries}});return {output:{status:a.all?'all':'part',scope:'grafana-response'},results:a.all?result.results:Object.fromEntries(Object.entries(result.results||{}).map(([k,v])=>[k,{status:v.status,error:v.error,frames:(v.frames||[]).map(f=>({schema:f.schema,rows:f.data?.values?.[0]?.length||0}))}])),...retain('grafana_query',result)};}
async function data(kind,a={}){
 const T=require('./tools');let tool,args;
 if(kind==='health'){tool='health';args={env:a.env||require('./config').envNames()[0],all:true};}
 else if(kind==='routes'){tool='api_routes';args={service:a.service,all:true};}
 else if(kind==='result'){tool='result_read';args={id:a.id,path:a.path,all:true};}
 else throw Error('Unknown Grafana dataset: health, routes or result');
 const r=await T.call(tool,args,{source:'grafana'});let rows;
 if(kind==='result')rows=Array.isArray(r.value)?r.value:r.value?.rows;else rows=r.view?require('./results').load(r.view.split('/').pop())?.rows:r.rows;
 if(!Array.isArray(rows))throw Error('Selected dataset is not a retained row array');
 return {rows,total:rows.length,at:new Date().toISOString(),sourceView:r.sourceView||r.view,sourceComplete:r.sourceComplete??null,truncated:!!r.truncated||typeof r.total==='number'&&r.total>rows.length};
}
async function example(a={}){const d=require('./grafana-example').dashboard(a);if(a.save)return dashboard({action:'save',dashboard:d,folderUid:a.folderUid});return {dashboard:d,...retain('grafana_example',d),guidance:'Preview only. Call grafana_example with save:true to create; query endpoints use the datasource credential, and buttons never carry tokens.'};}
module.exports={api,uid,url,link,retain,dashboards,dashboard,datasources,query,data,example};
