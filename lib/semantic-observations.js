// Optional local diagnostic evidence. Never used to determine proof status.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const A=require('./access'),R=require('./redact');
const enabled=()=>process.env.DT_SEMANTIC_VALUES==='1';
function digest(dir){
  if(!enabled())return;
  const h=crypto.createHash('sha256');
  for(const f of require('./codeindex').walk(dir))h.update(f.path).update('\0').update(fs.readFileSync(path.join(dir,f.path))).update('\0');
  return h.digest('hex');
}
function decode(s,bytes){
  if(typeof s!=='string')return s;
  if(bytes){
    const buf=Buffer.from(s,'base64');
    try{s=new TextDecoder('utf-8',{fatal:true}).decode(buf);if(/[\x00-\x08]/.test(s))throw Error();}
    catch{return '[binary '+buf.length+' bytes]';}
  }
  if(/^\s*[\[{]/.test(s))try{return JSON.parse(s);}catch{}
  return s;
}
function event(key,v){
  if(!v)return {};
  if(key.startsWith('kafka '))return {key:decode(v.key,true),value:decode(v.value,true)};
  if(key.startsWith('http '))return {method:v.method,path:v.path,body:decode(v.body)};
  return v;
}
function delta(left,right,required){
  const events=[];
  let total=0,limited=false;
  for(const replay of [left,right])if(!replay.nonce||replay.report.nonce!==replay.nonce||replay.report.version!==1)return;
  const cases=left.report.cases.length;
  if(!cases||cases!==right.report.cases.length)return;
  for(let i=0;i<cases;i++){
    const a=left.report.cases[i],b=right.report.cases[i];
    if(!a.id||a.id!==b.id||![a,b].every(c=>Number.isSafeInteger(c.quietMs)&&c.quietMs>=500&&c.action&&Object.hasOwn(c.action,'input'))||
      !equal(a.action.input,b.action.input)||a.action.method!==b.action.method)return;
    for(const key of new Set([...required,...Object.keys(a.effects),...Object.keys(b.effects)])){
      const x=a.effects[key],y=b.effects[key];
      if(!Array.isArray(x)||!Array.isArray(y)||![...x,...y].every(v=>require('./behavior-proof').concrete(key,v)))return;
      for(let j=0;j<Math.max(x.length,y.length);j++){
        if(equal(x[j],y[j]))continue;
        total++;
        if(events.length>=50){limited=true;continue;}
        events.push({id:a.id,key,index:j+1,beforeCount:x.length,afterCount:y.length,before:event(key,x[j]),after:event(key,y[j])});
      }
    }
  }
  const clean=R.clean(events);
  function flatten(value){
    const out=Object.create(null);
    let count=0;
    function visit(v,k){
      if(count>=80){limited=true;return;}
      if(v&&typeof v==='object'&&Object.keys(v).length){
        for(const [name,item] of Object.entries(v))visit(item,k+'/'+name.replaceAll('~','~0').replaceAll('/','~1'));
      }else if(k){
        const text=JSON.stringify(v);
        if(text.length>512)limited=true;
        out[k]=text.length>512?text.slice(0,512)+'…':text;
        count++;
      }
    }
    visit(value,'');
    return out;
  }
  for(const e of clean){e.before=flatten(e.before);e.after=flatten(e.after);}
  return {events:clean,total,cases,limited};
}
const file=(workspace,revisionSet)=>path.join(require('./semantic-code').base(),'observations',require('./semantic-protocol').digest([workspace,revisionSet])+'.json');
function save(workspace,session,left,right){
  const a=session.base.analysis;
  if(!enabled()||!a.revisionSet||!a.libraryGraphComplete||a.sourceDigest!==right.digest||!left.digest)return;
  const data=delta(left,right,session.base.required);
  if(!data)return;
  const dest=file(workspace,a.revisionSet);
  fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
  const tmp=dest+'.'+crypto.randomUUID();
  fs.writeFileSync(tmp,JSON.stringify({owner:A.owner(),head:session.candidate.head,before:left.digest,after:right.digest,data}),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,dest);
}
function load([before,after],[old,now]){
  if(!enabled()||!now?.workspace||old.workspace||old.warnings?.length||now.warnings?.length)return;
  A.checkTool('test_run');A.checkTool('workspace_read');
  const r=require('./util').readJson(file(now.workspace,now.revisionSet));
  const sources=a=>a.sources?.length?a.sources:[a];
  const libs=a=>sources(a).slice(1).map(s=>JSON.stringify([s.repo,s.sha,s.sourceDigest])).sort();
  if(r&&A.visible(r.owner)&&before.repo===after.repo&&before.sha===r.head&&after.sha===r.head&&
    sources(before)[0].sourceDigest===r.before&&sources(after)[0].sourceDigest===r.after&&equal(libs(before),libs(after)))return r.data;
}
module.exports={enabled,digest,delta,save,load};
