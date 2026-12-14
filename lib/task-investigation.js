// A task must have received the checkout's investigation in a PREVIOUS model
// turn. A parallel batch of "trace + overwrite" cannot use its own evidence.
const W=require('./workspace'),D=require('./durable-private-store');
const key=(workspace,file)=>D.hash(JSON.stringify([workspace,file]));
function production(path){
  return /\.(java|kt)$/i.test(path) && !/(^|\/)src\/(test|integrationTest|testFixtures|androidTest)\//.test(path);
}
function retain(run,args,result){
  if(!args.workspace || result.state!=='partial' || !result.graphRevision || !production(args.target))return;
  const {workspace,target}=args;
  const idx=W.index(workspace);
  if(!idx.list.some(f=>f.path===target))return;
  // A suffix match in a pinned library cannot authorize a checkout edit.
  const id=require('./semantic-identity');
  if(!result.resolved?.some(value=>{
    const ref=id.parseCode(value);
    return ref?.repo==='work/'+workspace && ref.revision===id.revision(idx);
  }))return;
  if(result.analysis?.sourceDigest!==idx.sourceDigest)return;
  const before=require('./behavior-proof').discover(workspace,[target]);
  const previous=run.investigations?.[key(workspace,target)]?.before;
  if(previous)for(const k of ['required','gaps'])before[k]=[...new Set([...previous[k],...before[k]])];
  const pin={before,digest:idx.sourceDigest,revision:W.read(workspace,target,{from:1,to:1}).revision,
    graph:result.graphRevision,turn:run.counts.modelCalls};
  (run.investigations ||= {})[key(workspace,target)]=pin;
}
function check(run,name,args){
  const batch=name==='workspace_write' && Array.isArray(args.files);
  const files=name==='test_run'||batch?args.files:['workspace_write','workspace_delete'].includes(name)?[args]:null;
  if(!Array.isArray(files)||!files.length||!args.workspace)return;
  const workspace=args.workspace,meta=W.checkId(workspace);
  let digest;
  for(const file of files){
    const {full,rel}=W.resolvePath(meta,file.path);
    if(!production(rel)||!require('node:fs').existsSync(full))continue;
    const pin=run.investigations?.[key(workspace,rel)];
    // A group revision is rechecked under the writer lock. Each production
    // file still needs its own prior investigation at the current revision.
    const expected=batch && args.expected_revision && file.expected_revision===undefined
      ? W.read(workspace,rel,{from:1,to:1}).revision : file.expected_revision;
    if(!pin || pin.turn>=run.counts.modelCalls || pin.revision!==expected ||
       pin.digest!==(digest??=W.reindex(workspace).sourceDigest))
      throw D.invalid('Before changing existing JVM source, call change_investigate with '+JSON.stringify({workspace,target:rel})+
        ' and inspect the returned callers, outbound effects and gaps in a separate turn. Read the current file revision before saving.','DT_TASK_GATES',409);
  }
}
function verify(run,id,candidate,proof){
  const files=candidate.files.filter(require('./change-proof').jvm);
  const b=proof.behavior;
  const now=require('./behavior-proof').discover(id,files);
  const before=files.map(f=>run.investigations?.[key(id,f)]?.before).filter(Boolean);
  const required=[...now.required,...before.flatMap(b=>b.required)];
  if(!b?.ok || W.reindex(id).sourceDigest!==b.analysis?.sourceDigest ||
     JSON.stringify(W.keys(id).slice(1))!==JSON.stringify(b.analysis.libraries) ||
     now.gaps.length || before.some(b=>b.gaps.length) || required.some(k=>!b.asserted.includes(k)))
    throw D.invalid('Require passing behavior assertions for all original and current effects. Reinvestigate graph gaps and rerun test_run.','DT_TASK_GATES',409);
}
module.exports={retain,check,verify};
