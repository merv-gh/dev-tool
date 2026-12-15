// Disposable real Open WebUI and semantic worker. No oracle feedback, retries or mutations.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync:exec}=require('node:child_process');
const assert=require('node:assert/strict');
const {root,tickets,candidate,run}=require('./flow-repair-probe.cjs');
const model=process.env.DT_EVAL_MODEL||'qwen3.5:9b',web=process.env.DT_WEBUI_URL;
const report={protocol:'dt.qwen-joern-fix/v2',model,transport:'Open WebUI /api/chat/completions',cases:[]};
// Optional comparison uses only previously captured paths. Never replay model turns.
const trace=process.argv[2]==='--reuse-graph'?JSON.parse(fs.readFileSync(process.argv[3],'utf8')):null;
if(trace)report.reusedGraph=true;
const selected=process.argv.indexOf('--case');
if(selected!==-1){
  report.only=process.argv[selected+1];
  assert.ok(Object.hasOwn(tickets,report.only),'Unknown case');
}
const diagnose=process.argv.includes('--diagnose');
if(diagnose)report.citationMode='expression';
let bearer;
async function api(url,body){
  const res=await fetch(web+url,{method:body?'POST':'GET',headers:{connection:'close','content-type':'application/json',
    ...(bearer?{authorization:'Bearer '+bearer}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(600000)});
  if(!res.ok)throw Error('Open WebUI '+res.status);
  return res.json();
}
async function ask(test,system,fields){
  const messages=[{role:'system',content:system},{role:'user',content:test.ticket}];
  const schema={type:'object',properties:Object.fromEntries(fields.map(k=>[k,{type:'string'}])),required:fields,additionalProperties:false};
  const started=Date.now();
  const data=await api('/api/chat/completions',{model,messages,stream:false,
    options:{think:false,num_ctx:8192,num_thread:3,num_predict:320,temperature:0,seed:42},
    response_format:{type:'json_schema',json_schema:{name:'response',schema}}});
  const content=data.choices[0].message.content;
  test.turns.push({system,fields,content,elapsedMs:Date.now()-started,tokens:data.usage?.total_tokens});
  console.error(content);
  return JSON.parse(content);
}
async function main(){
  const url=process.env.DT_SEMANTIC_LIVE_URL,token=process.env.DT_SEMANTIC_LIVE_TOKEN;
  assert.ok((trace||url&&token&&new URL(url).hostname==='127.0.0.1')&&new URL(web).hostname==='127.0.0.1','Use disposable loopback workers');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-flow-'));
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},semantic:{url,token,waitMs:0}}),{mode:0o600});
  try {
    const T=require('../lib/tools'),dir=path.join(home,'flow');
    fs.cpSync(path.join(root,'src'),dir,{recursive:true});
    const git=(...args)=>exec('git',args,{cwd:dir,encoding:'utf8'}).trim();
    process.env.GIT_AUTHOR_DATE=process.env.GIT_COMMITTER_DATE='2026-01-01T00:00:00Z';
    git('init','-q','-b','main');git('add','.');git('-c','user.name=Demo','-c','user.email=demo@example.invalid','commit','-qm','Flow');
    const sha=git('rev-parse','HEAD');report.sha=sha;
    const CI=require('../lib/codeindex'),repos='DEMO/flow';
    const idx=CI.load(CI.build(dir,repos,{project:'DEMO',repo:'flow',sha}).revisionKey);
    report.sourceDigest=idx.sourceDigest;
    const pairs=require('../lib/change-investigate').localCalls(repos);
    bearer=(await api('/api/v1/auths/signin',{email:'',password:''})).token;
    assert.ok((await api('/api/models')).data.some(m=>m.id===model));
    for(const [name,ticket] of Object.entries(tickets)){
      if(report.only&&report.only!==name)continue;
      const test={ticket,turns:[]};report.cases.push(test);
      try{
        const pick=await ask(test,'Which Java file contains the reported defect? Return its exact filename with extension. Indexed calls:\n'+pairs.map(p=>p.file+' '+p.target+' -> '+p.sink).join('\n'),['file']);
        const pair=pairs.find(p=>p.file===pick.file);
        assert.ok(pair&&pair.file===name+'.java','Wrong call selected');
        await evaluate(T,idx,test,pair,dir,name);
      }catch(e){test.failure=e.message;console.error(e.stack);process.exitCode=1;}
    }
  }finally{
    await require('../lib/state-store').close();
    fs.rmSync(home,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>console.log(JSON.stringify(report,null,2)));
async function evaluate(T,index,test,{target,sink,file},dir,name){
  const args={repos:'DEMO/flow',target:file,joern:true},start=Date.now();
  test.args=args;
  if(trace){
    assert.equal(trace.protocol,report.protocol);
    assert.equal(trace.sha,report.sha);
    assert.equal(trace.sourceDigest,index.sourceDigest);
  }
  let r=trace?trace.cases.find(c=>c.evidence?.target===target&&c.evidence?.sink===sink)?.evidence:await T.call('change_investigate',args);
  assert.ok(r&&(!trace||r.state==='done'),'Missing recorded evidence');
  while(r.state==='running')r=await T.call('change_investigate',{...args,job:r.job});
  test.queryMs=Date.now()-start;
  if(r.error)throw Error(r.error);
  test.evidence=r;
  assert.equal(r.target,target);
  assert.equal(r.sink,sink);
  assert.equal(r.sourceDigest,index.sourceDigest);
  assert.equal(r.sha,report.sha);
  const a=trace?{id:r.paths.dataflow[0]?.analysis}:require('../lib/semantic-code').resolve({revisionSet:r.revisionSet}).find(a=>a.sha===report.sha&&a.sourceDigest===index.sourceDigest);
  assert.ok(a?.id);
  for(const mode of ['dataflow','controlflow']){
    assert.ok(r.paths[mode].some(p=>p.analysis===a.id&&p.nodes.length>=2&&p.nodes.some(n=>n.file===file)),'Missing '+mode);
  }
  const source=fs.readFileSync(path.join(dir,file),'utf8');
  await repair(test,source,name);
}
async function repair(test,source,name){
  const r=test.evidence;
  const paths=r.paths.dataflow.map(p=>p.nodes.map(n=>diagnose?n.code:n.code+' ['+n.nodeId+']').join(' -> '));
  const guards=r.guards.map(gs=>gs.map(g=>g.expression+' is '+g.mustBe).join(', '));
  const edit=await ask(test,[
    diagnose?'Explain the cause in one sentence. Copy the exact guard expression and the arithmetic expression computing the outgoing argument from the paths. Supply one original Java line in before and its corrected line in after. Preserve unrelated behavior.':
    'Fix the reported control flow defect. Return exactly one original Java line in before and its corrected line in after. Preserve unrelated behavior. For provenance also copy the Joern nodeId for the calculation of the outgoing argument.',
    source,diagnose?'Joern data paths':'Joern data paths (node IDs in brackets)',...paths,'Joern conditions to reach '+r.sink+' (static paths)',...guards
  ].join('\n'),diagnose?['cause','guard','calculation','before','after']:['before','after','nodeId']);
  const patch=candidate(source,edit);
  test.line=patch.line;
  test.baseline=run(name,source);
  test.result=run(name,patch.code);
  assert.equal(test.baseline,'red');
  assert.equal(test.result,'green');
  test.citation=require('./flow-repair-probe.cjs').citation(r,edit,name,patch.line,diagnose);
  assert.ok(test.citation,'Missing arithmetic node citation');
}
