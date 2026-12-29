// Operator/read-only runtime projections; mutations cover cancellation, annotations and scoped result cleanup.
const A=require('./access'),R=require('./native-runner'),S=require('./state-store');
async function status(){try{await S.flush();}catch{}return {identity:A.owner(),...await R.recent({limit:100,jobLimit:50}),storage:S.status(),config:{...require('./tools').registryStatus(),...require('./config').generation(),registryRevision:require('./tools').registryStatus().revision},scheduler:require('./limit').status(),...(A.current().role==='admin'?{resultStorage:require('./results').storage(),operations:require('./operational-metrics').snapshot(),catalogs:require('./config').envNames().map(env=>({env,...require('./catalog-store').status(env)}))}:{}),runtimes:require('./js').runtimes(),cells:require('./js').cells(),trace:require('./trace').export({lines:300})};}
async function handle(req,res,url,send,readBody){const p=url.pathname;
 if (req.method === 'POST' && p === '/api/admin/runtime/results/cleanup') {
   A.requireAdmin();
   send(res, 200, await require('./results').cleanup(await readBody(req)));
   return true;
 }
 if(req.method==='GET'&&p==='/api/admin/runtime/events'){send(res,200,await require('./observations').list(Object.fromEntries(url.searchParams)));return true;}
 const event=p.match(/^\/api\/admin\/runtime\/events\/([a-f0-9-]{36})$/);if(req.method==='GET'&&event){const r=await require('./observations').get(event[1],Object.fromEntries(url.searchParams));send(res,r?200:404,r||{error:'Request event not found'});return true;}
 if(req.method==='GET'&&p==='/api/admin/runtime/observability'){send(res,200,await require('./telemetry').snapshot({traceId:url.searchParams.get('trace')||undefined}));return true;}
 if(req.method==='POST'&&p==='/api/admin/runtime/observability'){send(res,200,require('./telemetry').setEnabled((await readBody(req)).enabled));return true;}
 if(req.method==='GET'&&p==='/api/admin/runtime/observability/export'){send(res,200,require('./telemetry').chrome(await require('./telemetry').snapshot({traceId:url.searchParams.get('trace')||undefined})));return true;}
 if(req.method==='GET'&&p==='/api/admin/runtime/coverage'){send(res,200,require('./coverage').current());return true;}
 if(req.method==='GET'&&p==='/api/admin/runtime/coverage/source'){send(res,200,require('./coverage').source(url.searchParams.get('path')));return true;}
 if(req.method==='GET'&&p==='/api/admin/runtime'){send(res,200,await status());return true;}
 if(req.method==='GET'&&p==='/api/admin/runtime/trace'){const id=url.searchParams.get('execution');if(id&&!await R.execution(id)){send(res,404,{error:'No execution in this story'});return true;}send(res,200,require('./trace').export({executionId:id,lines:1500}));return true;}
 const execution=p.match(/^\/api\/admin\/execution\/([^/]+)(\/cancel)?$/);if(execution){const id=decodeURIComponent(execution[1]);if(req.method==='GET'&&!execution[2]){const item=await R.execution(id);send(res,item?200:404,item||{error:'Execution not found'});return true;}if(req.method==='POST'&&execution[2]){const b=await readBody(req);send(res,200,await R.execution(id,{cancel:true,reason:b.reason||'Cancelled from Admin'}));return true;}}
 if(req.method==='GET'&&p==='/api/admin/metadata'){send(res,200,await S.list({kind:url.searchParams.get('kind')||'calls',limit:Math.max(1,Math.min(500,Number(url.searchParams.get('limit'))||50)),before:url.searchParams.get('after')||url.searchParams.get('before')||undefined}));return true;}
 const metadata=p.match(/^\/api\/admin\/metadata\/(calls|jobs|executions)\/([^/]+)$/);if(metadata){const [,kind,raw]=metadata,id=decodeURIComponent(raw);if(req.method==='GET'){const item=await S.get(kind,id);send(res,item?200:404,item||{error:'Metadata not found'});return true;}if(req.method==='POST'){send(res,200,await S.edit(kind,id,await readBody(req)));return true;}}
 return false;
}
module.exports={status,handle};
