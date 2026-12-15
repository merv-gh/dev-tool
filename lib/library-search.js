// Search evidence is advisory. Only an exact source pin may enter a workspace.
const B=require('./bbindex'),G=require('./git'),P=require('./passport');
function repository(value){
  const [project,repo,...rest]=String(value).split('/');
  if(rest.length&&!B.safeDir(rest.join('/')))throw Error('Invalid module path');
  G.validateRepo(project,repo);
  return {project:project.toUpperCase(),repo,module:rest.join('/')||undefined};
}
function allowed(name,group){
  require('./access').checkTool(name);
  if(!require('./tools').enabled(require('./config').getTools())({name,group}))throw Error(name+' disabled');
}
function request(dep,reason,workspace){
  const {artifactId:artifact,groupId:group,version}=dep;
  return {artifact,group,version,reason,stage:dep.stage,candidates:dep.candidates,
    next:{tool:'library_search',arguments:{artifact,group,...(workspace?{workspace}:{})}},
    ask:'Which PROJECT/repo and module path publishes '+[group,artifact,version].filter(Boolean).join(':')+'?'};
}
async function search({artifact,group,workspace,repo}){
  const meta=workspace&&require('./workspace').checkId(workspace);
  const dependency={artifactId:artifact,groupId:group};
  let index=B.load(),warnings=[],requestedModule;
  if(repo){
    const {module,...target}=repository(repo);
    requestedModule=module;
    repo=target.project+'/'+target.repo;
    allowed('bitbucket_files','bitbucket');allowed('bitbucket_file','bitbucket');
    const {libraryResolutionTimeoutMs}=require('./config').getPersonal();
    const previous=index.repos.find(r=>r.repo===target.repo&&r.project===target.project);
    try{
      const [entry]=await require('./library-budget').bounded('Inspect '+repo,libraryResolutionTimeoutMs,
        ()=>require('./limit').network('bitbucket',()=>B.indexSome([target],{force:true})));
      if(entry.error)throw Error(entry.error);
      index={repos:[entry]};
    }catch(e){
      require('./execution').check();
      warnings.push(e.message+(previous?' Showing cached candidates.':''));
      index={repos:previous?[previous]:[]};
    }
  }
  const exact=B.lookup(dependency,index);
  const tokens=s=>String(s||'').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(t=>t.length>=2);
  const wanted=new Set(tokens(artifact));
  const candidates=[],submodules=[];
  if(meta&&!repo){
    const fs=require('node:fs'),file=require('node:path').join(meta.path,'.gitmodules');
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(stat?.isFile()&&stat.size<=1024*1024)
      for(const s of B.submodules(fs.readFileSync(file,'utf8'),meta.project))submodules.push({repo:meta.project+'/'+meta.repo,...s});
  }
  for(const r of index.repos){
    if(r.error)continue;
    const name=r.project+'/'+r.repo;
    if(r.limited)warnings.push(name+' build file preview limited');
    for(const s of r.submodules||[]){
      if(repo||tokens([s.dir,s.repositoryHint].join(' ')).some(t=>wanted.has(t)))submodules.push({repo:name,...s});
    }
    for(const m of [{...r.self,dir:null},...r.modules||[]]){
      if(requestedModule&&m.dir!==requestedModule)continue;
      const matches=exact.find(h=>h.project===r.project&&h.repo===r.repo&&h.module===m.dir);
      const words=new Set(tokens([r.repo,m.dir,m.artifactId].join(' ')));
      const overlap=[...wanted].filter(t=>words.has(t));
      const score=matches?.score??Math.round(70*overlap.length/Math.max(1,wanted.size));
      if(!score&&!repo)continue;
      const declared=m.groupId||r.self?.groupId;
      const compatible=!group||!declared||declared===group;
      candidates.push({repo:name,module:m.dir,artifact:m.artifactId,group:declared,build:m.build,
        score,why:matches?.why||'matching terms: '+overlap.join(', '),
        ...(workspace&&compatible&&m.artifactId===artifact?{next:{tool:'library_bind',arguments:{workspace,artifact,group,repo:name,module:m.dir||undefined}}}:{})});
    }
  }
  candidates.sort((a,b)=>b.score-a.score||a.repo.localeCompare(b.repo));
  const filter=tokens(artifact).filter(t=>!['starter','spring','boot','models','model','core'].includes(t)).sort((a,b)=>b.length-a.length)[0]||artifact;
  const hint=submodules.find(s=>s.repositoryHint&&s.repositoryHint!==repo);
  const inspect=hint&&{tool:'library_search',arguments:{workspace,artifact,group,repo:hint.repositoryHint}};
  const matches=candidates.filter(c=>c.next);
  const search={tool:'bitbucket_repos',arguments:{filter}};
  const ask=request({artifactId:artifact,groupId:group}).ask;
  // A tie must not turn into a pin just because a slug sorts first.
  return {artifact,group,workspace,total:candidates.length,candidates:candidates.slice(0,30),submodules:submodules.slice(0,30),
    warnings:warnings.slice(0,10),next:matches.length===1?matches[0].next:matches.length?undefined:inspect||search,
    ...(matches.length===1?{}:{ask,search}),
    guidance:'Inspect a candidate with library_search using repo=PROJECT/repo. For a Git submodule inspect its owning repository. Use library_bind only for a matching workspace dependency. Otherwise retry the original analysis after refreshing the correct repository. If still unclear ask for the publishing repository and module.'};
}
async function bind({workspace,artifact,group,repo,module},git){
  allowed('code_index','code');
  const target=repository(repo);
  if(target.module&&module&&target.module!==module)throw Error('Conflicting module paths');
  module=module||target.module;
  if(module&&!B.safeDir(module))throw Error('Invalid module path');
  const W=require('./workspace'),A=require('./workspace-analysis');
  return W.exclusive(workspace,async()=>{
    const meta=W.checkId(workspace),deps=P.extractSource(meta.path).dependencies.internal;
    const missing=A.closure(deps,meta.libs||[]).libraryRequests;
    const matches=missing.filter(d=>d.artifact===artifact&&(!group||group===d.group));
    if(matches.length!==1)throw Error('Select one unresolved workspace dependency by artifact and group');
    const selected=matches[0];
    const hint={...target,module:module||null,via:'workspace library_bind',explicit:true};
    const coordinate=[selected.group,artifact,selected.version].join(':');
    const analysis=await A.prepare(workspace,{git,hints:new Map([[coordinate,hint]]),librariesOnly:true});
    const pin=W.checkId(workspace).libs.find(l=>[l.groupId,l.artifactId,l.version].join(':')===coordinate);
    return {workspace,artifact,bound:!!pin,repo:pin?.repo,module:pin?.module,sha:pin?.sha,index:pin?.index,
      warnings:analysis.warnings,libraryRequests:analysis.libraryRequests,next:pin?'Retry the original tool on this workspace.':selected.ask};
  });
}
module.exports={request,search,bind};
