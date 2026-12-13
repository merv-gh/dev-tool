// A preparation barrier for JVM scenarios and checkout investigations. Resolve
// the entire closure before publishing pins. Never accept a default-branch guess.
const fs=require('node:fs'),path=require('node:path');
const W=require('./workspace'), CI=require('./codeindex'), E=require('./execution');
const P=require('./passport');
const dependency=d=>[d.groupId,d.artifactId,d.version].join(':');
function valid(deps,libs){
  const wanted=new Set(deps.map(dependency)), seen=new Set();
  for(const l of libs){
    const idx=l.index && CI.load(l.index);
    if(!idx?.immutable || !l.version || l.exactVersion!==true || l.found?.includes('(also ') || l.error || idx.sha!==l.sha ||
       !fs.existsSync(idx.root) || !['graph.json','tri.bin'].every(f=>fs.existsSync(path.join(idx.dir,f))))return false;
    seen.add(dependency(l));
    for(const d of l.internal||[])wanted.add(dependency(d));
  }
  return wanted.size===seen.size && [...wanted].every(k=>seen.has(k));
}
async function settle(result){
  let done=result;
  if(result.state==='running'){
    const jobs=require('./jobs');
    for(;;){
      E.check();
      const j=jobs.find(result.job);
      if(!j)throw Error('Preparation job disappeared. Retry preparation.');
      if(j.state!=='running'){
        done={...jobs.get(j.id).result,state:j.state,error:j.error};
        break;
      }
      await new Promise(resolve=>setTimeout(resolve,200));
    }
  }
  E.check();
  if(done.state!=='done'||done.error)throw Error(done.error||'Preparation '+done.state);
  return done;
}
async function semantic(workspace,snapshots){
  const args={repo:'work/'+workspace,composite:true,language:'java',waitMs:0};
  const result=await require('./tools').call('semantic_index',args,{source:'workspace-analysis'});
  const done=await settle(result);
  const sources=done.analyses?.flatMap(a=>a.state==='ready' && !a.coverage?.truncated ? a.sources||[a] : [])||[];
  if(done.state!=='done'||!done.ready||!done.revisionSet||!snapshots.length||
     snapshots.some(i=>!sources.some(s=>s.revisionKey===(i.revisionKey||i.key)&&s.sourceDigest===i.sourceDigest&&s.sha===i.sha)))
    throw Error(done.error||'Joern did not finish indexing the exact Java source closure. Retry preparation.');
  return done.revisionSet;
}
async function prepare(id,{joern=false,log=()=>{},git}={}){
  return W.exclusive(id,async()=>{
    const m=W.checkId(id),start=W.reindex(id).sourceDigest;
    const deps=P.extractSource(m.path).dependencies.internal;
    let libs=m.libs||[];
    if(!valid(deps,libs)){
      if(deps.length){
        require('./access').checkTool('code_index');
        if(!require('./tools').enabled(require('./config').getTools())({name:'code_index',group:'code'}))throw Error('code_index disabled');
        libs=await P.fetchLibraries(deps,git,{log});
        if(libs.some(l=>l.error?.includes('no Bitbucket repo declares')) && !require('./bbindex').load().builtAt){
          log('Build missing Bitbucket module index for unresolved internal dependencies');
          await settle(await require('./tools').call('catalog_sync',{what:'bitbucket'},{source:'workspace-analysis'}));
          libs=await P.fetchLibraries(deps,git,{log});
        }
        E.check();
        if(!valid(deps,libs))throw Error('Incomplete library graph. Verify exact tags, transitive versions and repository access for '+[...deps,...libs].map(dependency).join(', '));
      }else libs=[];
      if(W.reindex(id).sourceDigest!==start)throw Error('Checkout changed during library preparation');
      W.reindex(id,libs.map(({groupId,artifactId,version,repo,module,ref,index,sha,exactVersion,internal})=>
        ({groupId,artifactId,version,repo,module,ref,index,sha,exactVersion,internal})));
    }
    const snapshots=W.keys(id).map(k=>CI.load(k));
    for(const i of snapshots)if(!i?.impact_()?.preciseEdges)throw Error('Missing or obsolete source graph. Rebuild code_index.');
    const java=snapshots.filter(s=>s.list.some(f=>f.path.endsWith('.java')));
    const configured=require('./semantic-code').capabilities().configured;
    const revisionSet=joern || configured && java.length ? await semantic(id,java) : null;
    E.check();
    if(W.reindex(id).sourceDigest!==start)throw Error('Checkout changed during graph preparation');
    return {sourceDigest:start,libraries:libs.map(l=>l.index),revisionSet,joern:revisionSet?'ready':'not configured or no Java'};
  });
}
module.exports={prepare,settle};
