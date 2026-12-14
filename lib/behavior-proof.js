// Reviewed project-test observations. Only the runner opens a fresh report.
// Keep bodies, records and database contents out of task state and chat.
const fs=require('node:fs'),crypto=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const W=require('./workspace'),P=require('./scenario-package');
const manifest='src/test/resources/dt-effects.json';
const record=v=>v && typeof v==='object' && !Array.isArray(v);
const row=v=>record(v)&&Object.keys(v).length>0;
function concrete(key,v){
  if(!record(v))return false;
  if(key.startsWith('kafka '))return Object.hasOwn(v,'key') && Object.hasOwn(v,'value');
  if(key.startsWith('table '))return v.op==='insert' && v.before===null && row(v.after) ||
    v.op==='delete' && row(v.before) && v.after===null ||
    v.op==='update' && row(v.before) && row(v.after) && !equal(v.before,v.after);
  if(key.startsWith('http '))return /^[A-Z]+$/.test(v.method)&&/^\//.test(v.path)&&Object.hasOwn(v,'body')&&
    key==='http '+v.method+' '+(v.host||'')+v.path.split('?')[0];
  return false;
}
function validate(contract,required){
  if(contract?.version!==1||!Number.isInteger(contract.quietMs)||contract.quietMs<250||
     !Array.isArray(contract.cases)||!contract.cases.length)throw Error('Expected version 1 cases and quietMs >= 250');
  const ids=new Set(),positive=new Set(),negative=new Set();
  for(const c of contract.cases){
    if(!/^[a-zA-Z0-9_-]{1,80}$/.test(c?.id||'')||ids.has(c.id)||!record(c.effects)||
       !record(c.action)||!Object.hasOwn(c.action,'input')||
       Object.hasOwn(c.action,'returned')===Object.hasOwn(c.action,'threw'))throw Error('Require unique case IDs, action input and return or exception');
    ids.add(c.id);
    for(const k of required)if(!Object.hasOwn(c.effects,k))throw Error('Missing observation contract for '+k);
    for(const [k,items] of Object.entries(c.effects)){
      if(!Array.isArray(items)||!items.every(v=>concrete(k,v)))throw Error('Expected concrete records for '+k);
      (items.length?positive:negative).add(k);
    }
  }
  for(const k of new Set([...required,...positive,...negative]))
    if(!positive.has(k)||!negative.has(k))throw Error('Require positive and explicit negative cases for '+k);
  return [...positive].sort();
}
function verify(contract,required,nonce,report){
  const asserted=validate(contract,required);
  if(report?.nonce!==nonce||report.version!==1||!Array.isArray(report.cases)||report.cases.length!==contract.cases.length)
    throw Error('Missing, stale or incomplete behavior observations');
  for(const [i,c] of contract.cases.entries()){
    const actual=report.cases[i];
    if(!Number.isSafeInteger(actual?.quietMs)||actual.quietMs<contract.quietMs||!equal(actual.action,c.action)||
      actual.id!==c.id)throw Error('Action or quiet window mismatch for '+c.id);
    if(!equal(actual.schemas,c.schemas))throw Error('Schema registry mismatch for '+c.id);
    if(!equal(actual.effects,c.effects)){
      const failed=Object.keys(c.effects).filter(key=>!equal(actual.effects?.[key],c.effects[key]));
      throw Error('Exact effects mismatch for '+c.id+' ('+(failed.join(', ')||'unexpected destination')+')');
    }
  }
  return {ok:true,level:'project-test',asserted,cases:report.cases.length,quietMs:contract.quietMs};
}
function discover(id,files){
  const repo='work/'+id,G=require('./impact').load({repos:repo});
  const paths=new Set(files),roots=[];
  for(const n of G.nodes.values())if(n.repo===repo && n.kind==='method'&&!n.test&&paths.has(n.file))roots.push(n.id);
  const projection=require('./change-effects').project(G,roots);
  const keys=new Set(),gaps=[];
  for(const g of projection?.gaps||[])if(!['proxy-activation-unverified','inferred-repository-access','unverified-http-destination'].includes(g.kind))gaps.push(g.kind);
  for(const e of projection?.effects||[]){
    if(e.kind==='table' && e.access==='read')continue;
    if(e.kind==='kafka' && e.access==='produces'||e.kind==='table' && e.access==='write')keys.add(e.kind+' '+e.target);
    else if(e.kind==='http' && /^[A-Z]+ [^ ]*\//.test(e.route||e.target))keys.add('http '+(e.route||e.target));
    else gaps.push('unresolved '+e.kind+' '+e.target);
  }
  return {required:[...keys].sort(),gaps:[...new Set(gaps)]};
}
async function begin(id,options,env,log){
  const candidate=await require('./workspace-publication').candidate(id);
  const jvm=require('./change-proof').jvm;
  const files=options.paths||candidate.files.filter(jvm);
  // Serializers and factory methods are invoked by frameworks, outside static call edges.
  if(!options.paths&&(!files.length||files.some(f=>/\b(?:implements\s+(?:[\w.]+\.)?Serializer\s*<|@?AutoConfiguration\b|@?Configuration\b)/.test(
    fs.readFileSync(P.workspacePath(id,f).full,'utf8'))))){
    files.length=0;
    W.reindex(id);
    files.push(...W.index(id).list.map(f=>f.path).filter(jvm));
  }
  if(!files.length&&!options.joern)return;
  const analysis=await require('./workspace-analysis').prepare(id,{log,joern:options.joern});
  const idx=W.index(id);
  const {required,gaps}=discover(id,files);
  const classes=new Set(idx.impact_().classes.map(c=>c.file));
  for(const f of files)if(!classes.has(f))gaps.push('No indexed JVM class in '+f);
  const base={analysis,required,gaps};
  if(gaps.length)return {base,error:'Incomplete effect discovery. Review graph gaps.'};
  const nonce=crypto.randomUUID(),file='target/dt-effects-'+nonce+'.json';
  try{
    if(candidate.files.includes(manifest))throw Error('Behavior expectations must be reviewed in HEAD');
    if(!fs.existsSync(P.workspacePath(id,manifest,{missing:true}).full)){
      if(!required.length)return {base};
      try{return {base,candidate,auto:require('./automatic-behavior').plan(id,files,required)};}
      catch(e){require('./execution').check();return {base,error:e.message};}
    }
    const text=await require('./git').git(['show',candidate.head+':'+manifest],W.checkId(id).path);
    const contract=JSON.parse(text);
    validate(contract,required);
    const [type,method,...extra]=String(contract.adapter||'').split('#');
    const suffix='/'+type.replaceAll('.','/');
    const adapters=idx.list.filter(f=>/(^|\/)src\/(test|integrationTest)\//.test(f.path)&&
      ['.java','.kt','.groovy'].some(ext=>f.path.endsWith(suffix+ext)));
    if(!method||extra.length||adapters.length!==1||candidate.files.includes(adapters[0].path))
      throw Error('Require an unchanged reviewed adapter Class#method');
    await require('./git').git(['cat-file','-e',candidate.head+':'+adapters[0].path],W.checkId(id).path);
    env.DT_EFFECT_OUTPUT=P.workspacePath(id,file,{missing:true}).full;
    env.DT_EFFECT_NONCE=nonce;
    return {base,contract,nonce,file};
  }catch(e){require('./execution').check();return {base,error:'Check '+manifest+' in HEAD. '+(e instanceof SyntaxError?'Invalid JSON':e.message.startsWith('git')?'Missing reviewed contract or adapter':e.message.slice(0,200))};}
}
function finish(id,session,cases){
  const {base,error,contract,nonce,file}=session;
  if(error)return {...base,ok:false,error};
  if(session.auto)return session.proof||{...base,ok:false,error:'Automatic behavior replay did not complete'};
  if(!contract)return {...base,ok:true,asserted:[]};
  try{
    const full=P.workspacePath(id,file).full;
    const stat=fs.lstatSync(full);
    if(!stat.isFile()||stat.size>4194304)throw Error('Invalid behavior report');
    const report=JSON.parse(fs.readFileSync(full,'utf8'));
    const checked=verify(contract,base.required,nonce,report);
    if(!cases.some(c=>c.status==='passed' && c.class+'#'+c.name.replace(/\(\)$/,'')===contract.adapter))
      throw Error('No passing JUnit case for reviewed adapter '+contract.adapter);
    if(W.reindex(id).sourceDigest!==base.analysis.sourceDigest)throw Error('Source changed during observation');
    return {...base,...checked};
  }catch(e){return {...base,ok:false,error:e instanceof SyntaxError?'Invalid JSON observation report':e.message};}
  finally{try{fs.unlinkSync(P.workspacePath(id,file).full);}catch{}}
}
module.exports={begin,finish,discover,verify,concrete};
