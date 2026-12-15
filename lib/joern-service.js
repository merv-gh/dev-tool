// Named branch builds never retarget the deployment passport or default indexes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const S=require('./semantic-code'),P=require('./semantic-protocol'),A=require('./access');
const J=require('./jobs'),E=require('./execution'),W=require('./workspace'),CI=require('./codeindex');
const {readJson,writeJson}=require('./util'),passport=require('./passport'),git=require('./git');
const {settle,closure,prepare}=require('./workspace-analysis');
const directory=service=>path.join(S.base(),'services',P.digest(service));
function check(tool,group){
  A.checkTool(tool);
  if(!require('./tools').enabled(require('./config').getTools())({name:tool,group}))throw Error(tool+' disabled');
}
function saved(service){
  const dir=directory(service);
  if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir).filter(name=>name.endsWith('.json')).flatMap(name=>{
    const item=readJson(path.join(dir,name));
    if(item?.service!==service||!A.visible(item.owner))return [];
    const {owner,...data}=item;
    return [data];
  }).sort((a,b)=>b.savedAt.localeCompare(a.savedAt));
}
async function repository(service){
  const p=!service.includes('/')&&passport.loadDetected(service)?.repo;
  const target=p?.project&&p?.repo?p:await passport.resolveRepo(service,service.includes('/')?service:undefined);
  git.validateRepo(target.project,target.repo);
  return {project:target.project.toUpperCase(),repo:target.repo};
}
async function branchIndex(service,branch,log){
  check('code_index','code');
  const {project,repo}=await repository(service),key=project+'/'+repo;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dt-joern-'));
  try{
    log('Resolve '+key+' @ '+branch);
    const info=await git.fetchRef(project,repo,branch,{dir,gitKey:path.basename(dir)});
    if(info.fallback||!/^([a-f0-9]{40})$/i.test(info.sha)||git.isSha(branch)&&!info.sha.startsWith(branch.toLowerCase()))throw Error('Git did not resolve the requested revision');
    E.check();
    const extracted=passport.extractSource(info.path),deps=extracted.dependencies.internal;
    const libraries=deps.length?await passport.fetchLibraries(deps,git,{log}):[];
    const {pins,warnings,libraryRequests}=closure(deps,libraries);
    const root=CI.build(info.path,key,{project,repo,ref:branch,sha:info.sha,service,libs:pins.map(({index,artifactId,version,exactVersion})=>({index,artifactId,version,exactVersion}))},{extracted,publishAlias:false});
    const sourceRevisions=[{key:root.revisionKey,repo:key,sha:info.sha},...pins.map(l=>({key:l.index,repo:CI.load(l.index).baseKey,sha:l.sha,artifactId:l.artifactId,version:l.version,exactVersion:true}))];
    log('Index '+info.sha+' with '+pins.length+' verified libraries');
    const built=await settle(await S.index({sourceRevisions,composite:true,language:'java',detached:true,waitMs:0}));
    return {...built,warnings,libraryRequests,repo:key};
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
async function resolve(service,ref,workspace,log){
  if(P.ID.test(ref||'')){
    const item=saved(service).find(s=>s.analysis===ref);
    if(!item)throw Error('No saved analysis for this service and scope. Use joern_service with list=true.');
    return {snapshot:{...item,reused:true},analysis:S.load(ref)};
  }
  check('semantic_index','semantic');
  let result,repo;
  if(workspace){
    check('workspace_read','code');
    const meta=W.checkId(workspace),target=await repository(service);
    repo=target.project+'/'+target.repo;
    if(meta.project?.toUpperCase()+'/'+meta.repo!==repo)throw Error('Workspace belongs to a different repository');
    result=await prepare(workspace,{joern:true,log});
  }else{
    result=await branchIndex(service,ref,log);
    repo=result.repo;
  }
  E.check();
  const matches=S.resolve({revisionSet:result.revisionSet}).filter(x=>x.language==='java'&&x.repo===repo);
  if(matches.length!==1)throw Error('No unique service Java CPG in this revision set');
  const analysis=matches[0];
  const snapshot={service,repo,branch:workspace?undefined:ref,workspace,analysis:analysis.id,revisionSet:result.revisionSet,
    sha:analysis.sha,sourceDigest:analysis.sourceDigest,builtAt:analysis.builtAt,savedAt:new Date().toISOString(),
    libraryRequests:result.libraryRequests||[],warnings:result.warnings||[],truncated:!!analysis.coverage?.truncated};
  writeJson(path.join(directory(service),P.digest([analysis.id,workspace,ref])+'.json'),{...snapshot,owner:A.owner()});
  return {analysis,snapshot:{...snapshot,reused:result.reused}};
}
async function run(a,compare,log){
  const {service,target,sink,workspace,offset=0}=a;
  const refs=compare?[a.before,a.after]:[a.branch||(!workspace?'HEAD':undefined)];
  const selected=[];
  for(const [i,ref] of refs.entries()){
    E.check();
    const item=await resolve(service,ref,i===refs.length-1?workspace:null,log);
    if(i&&item.analysis.repo!==selected[0].analysis.repo)throw Error('Comparisons require the same repository');
    selected.push(item);
  }
  const snapshots=selected.map(s=>s.snapshot),analyses=selected.map(s=>s.analysis);
  log(compare?'Compare saved Joern projections':'Read retained service boundaries');
  let listingSource=false;
  try{
    check('code_read','code');
    if(snapshots.some(s=>s.workspace))check('workspace_read','code');
    listingSource=true;
  }catch{ /* Keep the projection-only view for restricted readers. */ }
  const data=await require('./semantic-query').query({operation:'snapshot',offset,listingSource},analyses.map(a=>({...a,ports:[]})));
  const present=require('./tools-semantic').present,ids=snapshots.map(s=>s.analysis);
  const title=service+' · '+snapshots.map(s=>s.workspace?'work/'+s.workspace:s.branch).join(' → ');
  const replay=compare?{service,before:ids[0],after:ids[1]}:{service,branch:ids[0]};
  if(target)Object.assign(replay,{target,sink});
  const warnings=snapshots.flatMap(s=>s.warnings);
  if(compare){
    try{
      check('test_run','code');
      data.observations=require('./semantic-observations').load(analyses,snapshots);
    }catch{ /* Static comparison remains available without workspace test access. */ }
  }
  const views=[];
  if(target){
    const from=require('./change-investigate').flowEndpoint(target,true);
    const to=sink&&require('./change-investigate').flowEndpoint(sink,false);
    const distinct=[...new Set(ids)];
    const requests=to?[{operation:'trace',analyses:distinct,from,to}]:distinct.map(analysis=>({operation:'flowmap',analysis,from}));
    for(const request of requests){
      let raw;
      try{raw=await settle(await S.query({...request,waitMs:0}));}
      catch(error){E.check();warnings.push('Path view unavailable. '+error.message);continue;}
      const label=to?'Value and control paths':('Entry map · '+(snapshots[ids.indexOf(request.analysis)].branch||snapshots[ids.indexOf(request.analysis)].workspace));
      const {view,visualizationError}=present(raw,{title:label,view:to?'semantic-path-trace':'semantic-flow-map'});
      if(view)views.push({label,view});else warnings.push(visualizationError);
    }
  }
  if(Buffer.byteLength(JSON.stringify(data))>19000000){
    delete data.listings;
    warnings.push('Listing exceeds the saved view budget. Showing retained path excerpts.');
  }
  const {view,visualizationError}=present({operation:'snapshot',snapshots,...data,views,replay,warnings},{title,view:'semantic-snapshot'});
  if(visualizationError)warnings.push(visualizationError);
  const result={view,snapshots,views,libraryRequests:snapshots.flatMap(s=>s.libraryRequests||[]),counts:data.counts,changes:data.changes,total:data.total,truncated:data.truncated,warnings,
    potentialImpacts:data.impacted.length,pathsLimited:data.pathsLimited,observedDifferences:data.observations?.total,
    preview:data.rows.slice(0,4).map(r=>({...r,...Object.fromEntries(['before','after'].map(k=>{
      if(!r[k])return [k,null];
      const {frames,inputs,sources,writes,paramNames,sql,...site}=r[k];
      if(sql)site.sql=sql.slice(0,1200);
      return [k,site];
    }))})),replay,next:data.nextOffset==null?undefined:{...replay,offset:data.nextOffset},
    meaning:'Static Java CPG changes and possible caller impact. '+(data.observations?'Matching generated replay differences in view.':'Runtime behavior is unverified.')};
  writeJson(path.join(directory(service),'runs',P.digest([ids,target,sink,offset])+'.json'),{...replay,target,sink,offset,view,views,owner:A.owner(),savedAt:new Date().toISOString()});
  return result;
}
async function invoke(a,compare){
  const name=compare?'joern_compare':'joern_service',prefix=name+':';
  check('semantic_query','semantic');
  let job;
  if(a.job){
    job=J.find(a.job);
    if(!job?.key?.startsWith(prefix))throw Error('No matching Joern job in this scope');
  }else{
    if(!/^[\w.~-]+(?:\/[\w.~-]+)?$/.test(a.service||'')||a.service.split('/').some(s=>s==='.'||s==='..'))throw Error('Use a service name or PROJECT/repo');
    if(a.list){
      const dir=path.join(directory(a.service),'runs');
      const runs=fs.existsSync(dir)?fs.readdirSync(dir).map(f=>readJson(path.join(dir,f))).filter(r=>r&&A.visible(r.owner)).map(({owner,...r})=>r).sort((a,b)=>b.savedAt.localeCompare(a.savedAt)):[];
      return {snapshots:saved(a.service),runs};
    }
    if(compare&&(!a.before||!!a.after===!!a.workspace))throw Error('Use before and either after or workspace');
    if(!compare&&a.workspace&&a.branch)throw Error('Choose a branch or a workspace');
    if(a.sink&&!a.target)throw Error('Provide target with sink');
    if(a.target)require('./change-investigate').flowEndpoint(a.target,true);
    if(a.sink)require('./change-investigate').flowEndpoint(a.sink,false);
    const {waitMs,all,...input}=a;
    job=J.start(prefix+P.digest(input),name+' '+a.service,log=>run(input,compare,log));
  }
  const result=await S.waitJob(job,a.waitMs??0);
  return result.state==='running'?{...result,next:{tool:name,arguments:{job:job.id,waitMs:30000}}}:result;
}
module.exports=({str,int})=>{
  const common={service:str('Service name or PROJECT/repo'),workspace:str('Current uncommitted workspace ID'),target:str('Optional entry method, kafka:topic or METHOD /path'),sink:str('Optional sink call, kafka:topic or METHOD /path'),job:str('Poll returned job'),waitMs:{...int('Wait up to 30 seconds',0),minimum:0,maximum:30000},offset:{type:'integer',minimum:0}};
  return [
    {name:'joern_service',description:'Build and save a full Java Joern graph for service and branch (default HEAD). Optional target opens an entry map. Add sink for paths. Use list=true to find saved analysis IDs and comparisons.',input:{...common,branch:str('Git branch, commit or saved analysis ID'),list:{type:'boolean'}}},
    {name:'joern_compare',description:'Compare two saved Java Joern graphs or Git branches for a service. Pass before and after, or before and workspace for uncommitted changes. Optional target and sink add before/after paths.',input:{...common,before:str('Baseline branch or saved analysis ID'),after:str('Candidate branch or saved analysis ID')}}
  ].map((tool,i)=>({...tool,group:'semantic',origin:'built-in',strictInput:true,run:a=>invoke(a,i===1)}));
};
