// Compact projection for models and Workbench. All evidence comes from enabled
// tools under the caller's current identity. Never parse a new revision here.
const A = require('./access');
const call = (name,args) => require('./tools').call(name,args,{source:'change-investigate'});
const short = value => String(value||'').slice(0,200);

function effectSummary(effects) {
  const targets=[...new Set(effects.map(e=>e.kind+' '+(e.route||e.target)))].slice(0,6);
  const example=effects.find(e=>e.advice?.matchedMethod);
  const parts=['Possible outbound effects: '+targets.join(', ')+'.'];
  if(example){
    const {phase,method,pointcut,matchedMethod}=example.advice;
    const anno=pointcut.match(/^@annotation\(([\w$.]+)\)$/);
    if(anno)parts.push('@'+anno[1]+' marks '+matchedMethod+'.');
    parts.push('If the proxy intercepts '+matchedMethod+', '+method+' is @'+phase+' advice'+
      (phase==='AfterReturning'?' after a successful return':phase==='AfterThrowing'?' on an exception':'')+'.');
  }
  if(effects.some(e=>e.kind==='http'&&e.route?.includes(' /')))parts.push('HTTP host unverified.');
  return parts.join(' ');
}

async function investigate({target,env,db,repos,repo,sha,workspace}) {
  A.checkEnv(env);
  if(workspace){
    if(workspace.includes('/'))throw require('./durable-private-store').invalid('For a repository set repos to PROJECT/repo and omit workspace. For a checkout use its workspace_resume ID.');
    if(repos) throw require('./durable-private-store').invalid('Choose workspace or repos, not both.');
    require('./workspace').index(workspace);
    repos='work/'+workspace;
  }
  const graph=await call('impact',{target,env,include_effects:true,...(db?{db}:{}),...(repos?{repos}:{}),limit:60});
  if (graph.ambiguous) return {state:'choose',target,env,candidates:graph.candidates,
    next:'Select one canonical ID and retry. Do not combine overloaded methods or databases.'};
  const forward=graph.forward;
  const gaps=[...(forward?.gaps||[])];
  if(forward?.omitted)gaps.push({kind:'effect-preview',omitted:forward.omitted});
  async function optional(name,args) {
    try { return await call(name,args); }
    catch (e) {
      require('./execution').check();
      gaps.push({kind:'unavailable',tool:name,reason:e.code||'failed'});
    }
  }
  const name=target.replace(/^(topic|kafka|table|pgfn|function|service|svc|es|endpoint):\s*/i,'');
  const pg=require('./semantic-identity').parsePg(graph.resolved?.[0]);
  const usage=pg ? await optional('pg_usage',{name:pg.db+':'+pg.object,env})
    : await optional('who_uses',{name,env});
  const resolvedKind=graph.resolved?.[0]?.split(':')[0];
  const kind=({topic:'kafka',table:'table',es:'es',endpoint:'http'})[resolvedKind];
  const databaseRows=(usage?.rows||usage?.edges||[]).filter(r=>r.db===pg?.db && (r.object||r.target)===pg?.object);
  const direct=pg ? databaseRows.map(r=>({service:r.user,role:r.role,where:r.where,kind:r.user_kind||r.userKind}))
    : (usage?.rows||[]).filter(r=>r.name===name && r.service && (!kind||r.kind===kind));
  if(!pg && db && direct.some(r=>r.kind==='table'))gaps.push({kind:'passport-database-unverified'});
  const edges=direct.slice(0,12).map(r=>({...(pg && r.kind!=='service'?{user:short(r.service)}:{service:short(r.service)}),role:short(r.role),where:short(r.where),...(pg?{kind:r.kind,db:pg.db}:{})}));
  if (usage?.note) gaps.push({kind:"stale-usage",reason:short(usage.note)});
  if (usage?.total>(usage?.rows||usage?.edges||[]).length || direct.length>edges.length) gaps.push({kind:'usage-preview',total:usage.total});
  const consumers=[...new Set(direct.filter(r=>r.role==='consumes').map(r=>short(r.service)))];
  const producers=[...new Set(direct.filter(r=>r.role==='produces').map(r=>short(r.service)))];
  const evidence=await optional('which_analyses_exist',{env,...(repo?{repo}:{}),...(sha?{sha}:{})});
  const analyses=(evidence?.analyses||[]).filter(x=>repo&&sha&&x.repo===repo&&x.sha===sha&&!x.workspace);
  if (!analyses.length) gaps.push({kind:evidence?.total?'unverified-revision':'no-retained-match'});
  const nearest=(graph.nearest||[]).slice(0,5).map(line=>short(line
    .replace(/code:[^@ ]+@[^: ]+:/g,'').replace(/^\d+ /,'').replace('topic topic:', 'topic ')));
  if(nearest.some(line=>line.includes('possible-advice')) && !gaps.some(g=>g.kind==='proxy-activation-unverified'))
    gaps.push({kind:'proxy-activation-unverified',detail:'A matching pointcut is conditional. Verify the Spring proxy path.'});
  const known=Boolean(graph.resolvedTotal||edges.length);
  const next=!known?{tool:'find',arguments:{q:name,env}}:
    analyses.length===1?{tool:'what_happens_from',arguments:{analysis:analyses[0].id,env},missing:['entry']}:
    evidence?.total?{tool:'which_analyses_exist',arguments:{env},missing:['repo','sha']}:
    {tool:'semantic_capabilities',arguments:{}};
  const summary=consumers.length?'Known consumers: '+consumers.join(', ')+'. The list is incomplete. Other consumers and producers may exist. Removal risks breaking these consumers.':
    forward?.effects.length?effectSummary(forward.effects):
    known?'Inspect the indexed dependencies before editing.':'Target unresolved. Check the catalog and indexed revisions.';
  return {state:known?'partial':'unresolved',target,env,summary,...(workspace?{workspace}:{}),...(forward?{effects:forward.effects,sources:forward.sources,methodsVisited:forward.methods}:{}),consumers,producers,edges,nearest,
    services:[...new Set([...(graph.services||[]),...direct.filter(r=>!pg||r.kind==="service").map(r=>r.service)])].slice(0,12),
    tests:(graph.tests||[]).slice(0,4),endpoints:(graph.endpoints||[]).slice(0,4),
    limits:'Static evidence only. Additional callers, runtime behavior, predicates and payload flow are unverified.',
    gaps:[...gaps,...(graph.gaps||[]).slice(0,3)],graphGaps:graph.gapTotal,cutReasons:graph.cutReasons,
    traversalComplete:graph.traversalComplete,graphRevision:graph.graphRevision,
    resolved:graph.resolved?.slice(0,3),continuation:graph.continuation,
    retainedCandidates:evidence?.total,matchingAnalyses:analyses.slice(0,3).map(x=>x.id),
    next,view:graph.view||usage?.view,usageView:usage?.view};
}

// Only propose local calls. A library may have a separate CPG and revision.
function localCalls(repos,env,file){
  A.checkTool('impact');
  A.checkEnv(env);
  const graph=require('./impact').load({repos,env}),pairs=new Map();
  for(const n of graph.nodes.values()){
    if(n.kind!=='method'||n.repo!==repos||file&&n.file!==file)continue;
    for(const e of graph.fwd.get(n.id)||[]){
      const dest=graph.nodes.get(e.to);
      if(e.kind!=='calls'||dest?.kind!=='method'||dest.repo!==repos)continue;
      pairs.set(JSON.stringify([n.id,dest.id]),{file:n.file,target:n.name.split('#').pop(),sink:dest.name.split('#').pop(),line:n.line});
    }
  }
  return [...pairs.values()];
}

function flowEndpoint(value,source){
  if(/^[\w$]+$/.test(value||''))return {kind:source?'method':'call',name:value};
  const topic=/^kafka:([\w.-]+)$/.exec(value);
  if(topic)return {kind:source?'kafka-consume':'kafka-produce',topic:topic[1]};
  const http=/^(GET|HEAD|PUT|POST|DELETE|PATCH|OPTIONS) (\/\S*)$/i.exec(value);
  if(http)return {kind:source?'http-ingress':'http-egress',method:http[1].toUpperCase(),route:http[2]};
  throw Error('Use an entry method or sink call name, kafka:topic, or HTTP method and path such as POST /orders');
}

// A paired query keeps small clients on one revision across both traversals.
async function flow({repos,repo,sha,workspace,target,sink,env},log){
  A.checkEnv(env);
  A.checkTool('semantic_query');
  const CI=require('./codeindex'), preparation=require('./workspace-analysis');
  const key=repos||repo;
  if (!!key===!!workspace || repos&&repo&&repos!==repo || key?.startsWith('work/'))
    throw Error('Choose a workspace or one exact indexed repository');
  const file=!sink&&!workspace?target:null;
  if(!file){flowEndpoint(target,true);flowEndpoint(sink,false);}
  let revisionSet,sourceDigest,revision,libraryRequests=[],warnings=[];
  if(workspace){
    if(sha)throw Error('Use an indexed repository to pin a commit, or omit sha for checkout contents');
    ({revisionSet,sourceDigest,warnings,libraryRequests}=await preparation.prepare(workspace,{joern:true,log}));
  }else{
    if(!CI.select(key).includes(key))throw Error('Use an exact repository index key');
    const index=CI.load(key);
    if(!index || sha&&sha!==index.sha)throw Error('Repository revision mismatch');
    if(file){
      const pairs=localCalls(key,env,file);
      if(pairs.length!==1)return {state:'choose',file,candidates:pairs.slice(0,12),total:pairs.length,
        next:'Specify target and sink method names. For overloads use semantic_query with narrower selectors.'};
      ({target,sink}=pairs[0]);
    }
    sourceDigest=index.sourceDigest;
    revision=index.sha;
    const ready=await preparation.settle(await call('semantic_index',{revisionKey:index.revisionKey||key,waitMs:0}));
    if(!ready.ready || !ready.analyses?.some(a=>a.sourceDigest===index.sourceDigest && a.sha===index.sha))
      throw Error('Joern did not index the requested source revision');
    revisionSet=ready.revisionSet;
  }
  if(!revisionSet)throw Error('No matching Joern revision set');
  const paths={},gaps=[],results=[],analyses=new Map(),effects=new Map();
  let truncated=false,transportEndpoints;
  for(const mode of ['dataflow','controlflow']){
    const result=await preparation.settle(await call('semantic_query',{revisionSet,operation:'paths',mode,
      from:flowEndpoint(target,true),to:flowEndpoint(sink,false),maxHops:30,waitMs:0,format:'full'}));
    const matches=(result.results||[]).filter(p=>p.kind===(mode==='dataflow'?'data-flow':'control-flow')&&
      (!file||p.nodes.some(n=>n.file===file)));
    transportEndpoints ||= result.transportEndpoints;
    results.push(...matches);
    truncated ||= !!result.truncated;
    for(const a of result.analyses||[])analyses.set(a.id,a);
    for(const e of result.repositoryEffects||[])effects.set(JSON.stringify(e),e);
    if(!matches.length)gaps.push('Missing '+mode+' evidence');
    if(result.truncated || matches.length>3)gaps.push(mode+' preview incomplete');
    gaps.push(...(result.gaps||[]).slice(0,4));
    paths[mode]=matches.slice(0,3).map(p=>({analysis:p.analysisId,kind:p.kind,
      nodes:p.nodes.map(({file,line,nodeId,code})=>({file,line,nodeId,code:short(code)})),
      conditions:p.conditions,caveats:p.caveats}));
  }
  if(workspace && require('./workspace').reindex(workspace).sourceDigest!==sourceDigest)
    throw Error('Checkout changed during Joern traversal');
  const guards=paths.controlflow.map(path=>(path.conditions||[]).map(c=>({
    line:c.line,expression:short(c.expression),mustBe:c.polarity==='true'||c.polarity==='false'?c.polarity:'unknown',
  })));
  const repositoryEffects=[...effects.values()];
  const {view,visualizationError}=require('./tools-semantic').present({
    operation:'paths',mode:'paired',results,transportEndpoints,repositoryEffects,analyses:[...analyses.values()],truncated,gaps:gaps.map(g=>typeof g==='string'?{detail:g}:g),warnings,revisionSet
  },{title:'Joern · '+target+' → '+sink});
  return {target,sink,view,transportEndpoints,visualizationError,revisionSet,sourceDigest,sha:revision,guards,paths,staticOnly:true,gaps,warnings,libraryRequests,
    ...(repositoryEffects.length?{repositoryEffects}:{}),
    next:'For each path, all listed guards must have the shown truth values to reach the sink. Cite the exact calculation and guard with file and line. Check equality and both sides of each boundary with tests. Static paths do not establish feasibility.'};
}
module.exports={investigate,flow,localCalls,flowEndpoint};
