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
module.exports={investigate};
