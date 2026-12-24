// Replay inputs are separate from clipped operational logs. No response bodies are collected here.
const path=require('node:path'),A=require('./access'),D=require('./durable-private-store');
const store=()=>D.create(A.scopedDirectory(path.join(require('./config').HOME,'investigation-capture')),2*1048576);
const supported=new Set(['pg_query','clickhouse_query','es_search','api_request_replay','ui_trace','api_browser_open','api_browser_action']);
function record(tool,args,result,{source,error}={}){
 if(!supported.has(tool)||String(source).startsWith('investigation')||tool==='ui_trace'&&(!args.capture||!args.id))return;
 try{
  let cell,runtimeGap;if(tool==='api_browser_action'){if(args.describe||['snapshot','network_requests','take_screenshot','wait_for','hover'].includes(args.action||'snapshot'))return;store().update('recent',old=>store().write('recent',{entries:[...(old?.entries||[]),{at:new Date().toISOString(),tool,gap:'Browser interaction has no portable locator recipe. Save ui_trace_save with role/name or selector steps, then capture=true, or add a reviewed UI cell.'}].slice(-40)}));return;}else if(tool==='api_browser_open'){const url=args.url||(args.site?require('./config').siteUrl(args.link?args.site+'.'+args.link:args.site,args.params):null);if(!url)return;cell={kind:'ui',arguments:{recipe:{url,steps:[]}}};}else if(tool==='ui_trace'){const r=require('./ui-trace').get(args.id,args.revision);cell={kind:'ui',arguments:{recipe:r.definition.recipe}};if(Object.keys(args.params||{}).length)runtimeGap='Runtime UI values excluded; supply named runtime strings when reproducing.';}
  else if(tool==='api_request_replay'){let request=args.request||args.prepared?.request||result?.request;if(!request&&args.exchange)request=require('./api-client').get(args.exchange).request;if(!request)return;cell={kind:'api',arguments:{request,...(args.auth_profile?{auth_profile:args.auth_profile}:{})}};if(Object.keys(args.params||{}).length)runtimeGap='Runtime API values excluded; supply named runtime strings when reproducing.';}
  else cell={kind:tool==='pg_query'?'pg':tool==='clickhouse_query'?'clickhouse':'elastic',arguments:args};
  // Never substitute redacted placeholders into an executable recipe.
  const cleaned=require('./portable-definition').clean(cell),safe=JSON.stringify(cleaned)===JSON.stringify(cell)&&Buffer.byteLength(JSON.stringify(cell))<=65536&&!JSON.stringify(cell).includes('[redacted]');
  const entry={at:new Date().toISOString(),tool,...(safe?{cell,...(runtimeGap?{gap:runtimeGap}:{})}:{gap:'Replay inputs omitted: credentials, redaction or 64 KiB input limit. Supply reviewed arguments manually.'}),...(error?{observedError:require('./redact').clean(error).slice(0,300)}:{})};
  store().update('recent',old=>store().write('recent',{entries:[...(old?.entries||[]),entry].slice(-40)}));
 }catch{} // Capturing a convenience recipe never changes the source call outcome.
}
function recent(){return store().read('recent')?.entries||[];}
module.exports={record,recent};
