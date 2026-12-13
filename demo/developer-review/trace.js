// Use only against the local demo. Project the cached graph without reading source files.
const port = Number(process.argv[2] || 4800);
async function call(name,args) {
  const r = await fetch('http://127.0.0.1:'+port+'/api/tool/'+name,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args)
  });
  const body = await r.json();
  if (!r.ok || body.error) throw Error(JSON.stringify(body));
  return body.result;
}
(async()=>{
  const name = 'order_created';
  const catalog = await call('find',{q:name,env:'demo'});
  const uses = await call('who_uses',{name,env:'demo'});
  const graph = await call('impact',{target:name,env:'demo'});
  const pg = await call('pg_usage',{name:'sales.orders',env:'demo'});
  const analyses = await call('which_analyses_exist',{env:'demo'});
  const result = {
    catalog,
    topic:name, indexedUsers:uses.rows.map(({service,role,where})=>({service,role,where})),
    serviceSummary:graph.services, nearest:graph.nearest.slice(0,2),
    graphRevision:graph.graphRevision, traversalComplete:graph.traversalComplete,
    complete:graph.complete, gapCount:graph.gapTotal, gaps:graph.gaps,
    table:'sales.orders', tableRoles:pg.summary, sampleTableEdge:pg.rows[0],
    retainedAnalyses:analyses.total,
    warning:'Static associations only. Missing users, control paths and payload flow remain possible.'
  };
  console.log(JSON.stringify(result,null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
