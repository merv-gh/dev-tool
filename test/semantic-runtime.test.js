const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-semantic-runtime-'));
process.env.DT_HOME = home; process.env.DT_LOG = 'quiet'; process.env.DT_RATE_PER_SEC = '0';
for (const name of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_PASSPORTS_DIR','DT_SEMANTIC_URL','DT_SEMANTIC_TOKEN']) delete process.env[name];
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ envs: { dev: {} } }));
const P = require('../lib/semantic-protocol'), A = require('../lib/access'), E = require('../lib/execution');
const { createWorker, Admission } = require('../lib/semantic-worker');
const token = 'test-semantic-worker-token-12345', workerData = path.join(home, 'worker');
const executable = path.join(home, 'fake-frontend');
// Real subprocesses exercise streaming, process-group cancellation and artifacts. Semantic correctness
// is tested against the real Joern image in semantic.live.test.js, not inferred from this fixture.
fs.writeFileSync(path.join(home, 'frontend.js'), `
const fs=require('fs'),path=require('path'),{spawn}=require('child_process');
const args=process.argv.slice(2),get=k=>(args.find(a=>a.startsWith(k+'='))||'').slice(k.length+1);
if(args.includes('--script')){
 const out=get('out');
 if(get('enrichedPath')){
  fs.copyFileSync(get('cpgPath'),get('enrichedPath'));
  fs.writeFileSync(out,[{type:'meta',protocol:'dt.semantic.projection/v1',version:1,language:'JAVASRC',overlays:['ossdataflow'],capabilities:{calls:true,dataFlow:true}},{type:'symbol',id:'1',kind:'method',name:'create',bodyDigest:require('crypto').createHash('sha256').update(fs.readFileSync(get('cpgPath'))).digest('hex'),fullName:'Orders.create:java.lang.String(java.lang.String)',signature:'java.lang.String(java.lang.String)',file:'Orders.java',line:1,endLine:5,parameters:[{id:'2',name:'id',type:'java.lang.String',index:1}],returnId:'3'},{type:'port',id:'out',portType:'kafka-produce',method:'1',file:'Orders.java',line:3,boundary:{topic:'joern.orders'}},{type:'summary',counts:{symbol:1,port:1},truncated:false,gaps:[]}].map(JSON.stringify).join('\\n')+'\\n');
 }else fs.writeFileSync(out,JSON.stringify({type:'summary',truncated:false,gaps:[]})+'\\n');
}else{
 const out=args[args.indexOf('--output')+1],source=args.find(a=>!a.startsWith('-')&&fs.existsSync(a)&&fs.statSync(a).isDirectory());
 const text=fs.readFileSync(path.join(source,'Orders.java'),'utf8');
 if(text.includes('FAIL_PARSE'))process.exit(2);
 if(text.includes('WAIT_PARSE')){const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);fs.writeFileSync(path.join(process.cwd(),'child.pid'),String(child.pid));setInterval(()=>{},1000);}
 else if(text.includes('SLOW_PARSE'))setTimeout(()=>fs.writeFileSync(out,'retained-cpg:'+text),2000);
 else fs.writeFileSync(out,'retained-cpg:'+text);
}
`);
fs.writeFileSync(executable, `#!/bin/sh\nexec '${process.execPath.replace(/'/g, "'\\''")}' '${path.join(home,'frontend.js').replace(/'/g, "'\\''")}' "$@"\n`, { mode: 0o755 });
let worker, url;
const options = { data: workerData, token, java: executable, js: executable, joern: executable, parseMemoryMb: 128, queryMemoryMb: 128, totalMemoryMb: 256, parseConcurrency: 1, queryConcurrency: 1, timeoutMs: 30000 };
const owner = A.owner();
const headers = (scope = owner) => ({ authorization: `Bearer ${token}`, 'x-dt-owner': Buffer.from(JSON.stringify(scope)).toString('base64url') });
async function call(route, options = {}) { const r = await fetch(url + route, { ...options, headers: { ...headers(), ...options.headers } }); return { status: r.status, body: await r.json() }; }
function upload(text, { id = `${'a'.repeat(64)}-${crypto.randomBytes(16).toString('hex')}`, filename = 'Orders.java' } = {}) {
  const digest = crypto.createHash('sha256').update(filename).update('\0').update(text).update('\0').digest('hex');
  return { id, body: [{ type:'request', protocol:P.VERSION, id, key:'a'.repeat(64), sourceDigest:digest, language:'java' }, { type:'file', path:filename, content:Buffer.from(text).toString('base64') }, {type:'end'}].map(JSON.stringify).join('\n')+'\n' };
}
async function ready(id, states = ['ready','failed','cancelled','interrupted']) { const deadline=Date.now()+20000;while(Date.now()<deadline) { const r=await call(`/v1/jobs/${id}`); if(states.includes(r.body.state))return r.body; await new Promise(r=>setTimeout(r,30)); } throw Error('worker job did not settle'); }
test.before(async () => { worker=createWorker(options); await new Promise(r=>worker.server.listen(0,'127.0.0.1',r));url=`http://127.0.0.1:${worker.server.address().port}`; });
test.after(async () => { await worker.close();await require('../lib/isolate').stop();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true}); });

test('worker requires service authentication and trusted owner identity on every data endpoint', async () => {
  assert.equal((await fetch(url+'/v1/info')).status,401);
  const bad={...owner,scopeKey:'wrong'};assert.equal((await call('/v1/info',{headers:headers(bad)})).status,401);
  const info=await call('/v1/info');assert.equal(info.status,200);assert.equal(info.body.protocol,P.VERSION);assert.equal(info.body.limits.totalMemoryMb,256);
});
test('source transfer rejects traversal, bad digests and truncated uploads', async () => {
  const bad=upload('class Orders {}',{filename:'../escaped.java'});assert.equal((await call('/v1/jobs',{method:'POST',body:bad.body})).status,400);assert.equal(fs.existsSync(path.join(workerData,'legacy','escaped.java')),false);
  const incomplete=upload('class Orders {}');assert.equal((await call('/v1/jobs',{method:'POST',body:incomplete.body.replace(/\{"type":"end"\}\n$/,'')})).status,400);
  const wrong=upload('class Orders {}');assert.equal((await call('/v1/jobs',{method:'POST',body:wrong.body.replace(/"sourceDigest":"[a-f0-9]+"/,'"sourceDigest":"'+'0'.repeat(64)+'"')})).status,400);
});
test('ready CPG and projection survive a failed build of another generation, and are private', async () => {
  const one=upload('class Orders {}');assert.equal((await call('/v1/jobs',{method:'POST',body:one.body})).status,202);assert.equal((await ready(one.id)).state,'ready');
  const {timings}=await ready(one.id);
  assert.ok(timings.parsingMs>0 && timings.enrichingMs>0);
  const file=path.join(workerData,'legacy',one.id,'cpg.bin'),before=fs.readFileSync(file);
  const failure=upload('FAIL_PARSE');await call('/v1/jobs',{method:'POST',body:failure.body});assert.equal((await ready(failure.id)).state,'failed');assert.deepEqual(fs.readFileSync(file),before);
  const other=A.normalize({principalId:'other',storyId:'story',multiUser:true});assert.equal((await call(`/v1/jobs/${one.id}`,{headers:headers(other)})).status,404);
  const result=await fetch(url+`/v1/jobs/${one.id}/projection`,{headers:headers()});assert.match(await result.text(),/"type":"summary"/);
});
test('cancellation drains the actual running process tree and prevents a queued parse from starting', async () => {
  const running=upload('WAIT_PARSE'),queued=upload('class Orders {}');await call('/v1/jobs',{method:'POST',body:running.body});await ready(running.id,['parsing']);
  const childFile=path.join(workerData,'legacy',running.id,'child.pid');for(let i=0;i<500&&!fs.existsSync(childFile);i++)await new Promise(r=>setTimeout(r,20));assert.ok(fs.existsSync(childFile));
  await call('/v1/jobs',{method:'POST',body:queued.body});assert.equal((await call(`/v1/jobs/${queued.id}`)).body.state,'queued');
  await call(`/v1/jobs/${queued.id}/cancel`,{method:'POST'});assert.equal((await ready(queued.id)).state,'cancelled');assert.equal(fs.existsSync(path.join(workerData,'legacy',queued.id,'raw.cpg.bin')),false);
  await call(`/v1/jobs/${running.id}/cancel`,{method:'POST'});assert.equal((await ready(running.id)).state,'cancelled');assert.equal(fs.existsSync(path.join(workerData,'legacy',running.id,'cpg.bin')),false);
  const pid=Number(fs.readFileSync(childFile));for(let i=0;i<50;i++){try{process.kill(pid,0);await new Promise(r=>setTimeout(r,20));}catch{return;}}assert.fail('cancelled descendant process is still running');
});
test('client publishes immutable revisions, reuses matching cache and retains old generation after failed reparse', async () => {
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},semantic:{url,token,waitMs:30000}}));require('../lib/config').reload();
  const CI=require('../lib/codeindex'),S=require('../lib/semantic-code'),source=path.join(home,'source');fs.mkdirSync(source);fs.writeFileSync(path.join(source,'Orders.java'),'class Orders { String create(String id) { return id; } }');
  fs.writeFileSync(path.join(source,'Listener.java'),'class Listener { @KafkaListener(topics="inbox") void handle(String value) {} }');
  fs.writeFileSync(path.join(source,'OrderRepo.java'),'interface OrderRepo extends JpaRepository<Order, Long> {}');
  const one=CI.build(source,'P/orders',{project:'P',repo:'orders',sha:'1'.repeat(40)});
  const built=await S.index({revisionKey:one.revisionKey,waitMs:30000});assert.equal(built.ready,true,JSON.stringify(built));assert.equal(built.analyses.length,1);
  const declarations=path.join(S.load(built.analyses[0].id).dir,'repositories.json');
  assert.equal(JSON.parse(fs.readFileSync(declarations,'utf8'))[0].entityType,'Order');
  const transports=JSON.parse(fs.readFileSync(path.join(path.dirname(declarations),'transports.json'),'utf8'));
  assert.equal(transports[0].methods[0].ports[0].boundary.topic,'inbox');
  const T=require('../lib/tools'),query=await T.call('semantic_query',{analysis:built.analyses[0].id,operation:'flowmap',from:{name:'create'},waitMs:30000,format:'full'});
  assert.ok(query.job);const observed=await T.call('semantic_query',{job:query.job,waitMs:30000,format:'full'});assert.equal(observed.job,query.job);assert.equal(observed.state,'done');
  await assert.rejects(T.call('semantic_query',{}),e=>e.code==='DT_ARGUMENT_INVALID'&&/operation/.test(e.message));
  const reused=await S.index({revisionKey:one.revisionKey,waitMs:30000});assert.equal(reused.reused,true);assert.equal(reused.analyses[0].id,built.analyses[0].id);
  fs.writeFileSync(path.join(source,'Orders.java'),'class Orders { String updated(String id) { return id; } }');const two=CI.build(source,'P/orders',{project:'P',repo:'orders',sha:'2'.repeat(40)});
  const next=await S.index({revisionKey:two.revisionKey,waitMs:30000});assert.equal(next.ready,true,JSON.stringify(next));assert.notEqual(next.analyses[0].id,built.analyses[0].id);assert.equal(S.list({versions:true}).total,2);
  fs.writeFileSync(path.join(source,'Orders.java'),'FAIL_PARSE');const bad=CI.build(source,'P/orders',{project:'P',repo:'orders',sha:'3'.repeat(40)});
  const failure=await S.index({revisionKey:bad.revisionKey,waitMs:30000});assert.equal(failure.state,'failed');assert.equal(S.list().analyses[0].id,next.analyses[0].id);assert.equal(S.load(built.analyses[0].id).sha,'1'.repeat(40));
  const other=A.normalize({principalId:'other',storyId:'story',multiUser:true});await A.run(other,async()=>{assert.equal(S.list({versions:true}).total,0);assert.throws(()=>S.resolve({revisionSet:built.revisionSet}),/not available/);});
});
test('weighted admission keeps independent slots within the total budget and cancels waiting tasks', async () => {
  const scheduler=new Admission({parseMemoryMb:150,queryMemoryMb:100,totalMemoryMb:200,parseConcurrency:2,queryConcurrency:2});
  let release;const gate=new Promise(r=>release=r),a=new AbortController(),b=new AbortController();
  const first=scheduler.run('parse','one',a.signal,()=>gate),second=scheduler.run('query','two',b.signal,()=>assert.fail('cancelled queued query started'));
  assert.equal(scheduler.status().reservedMemoryMb,150);assert.equal(scheduler.status().queued,1);b.abort(Error('cancelled'));await assert.rejects(second,/cancelled/);release();await first;
});
test('identical deep queries reuse their scoped saved result instead of starting another JVM', async () => {
  const S=require('../lib/semantic-code'),analysis=S.load(S.list().analyses[0].id),request={operation:'slice',mode:'dataflow',fromNodeIds:['2'],toNodeIds:['3'],budgetMs:5000};
  const count=()=>fs.readdirSync(path.join(workerData,'legacy')).filter(id=>P.ID.test(id)&&JSON.parse(fs.readFileSync(path.join(workerData,'legacy',id,'job.json'))).kind==='query').length;
  const before=count(),first=await S.runQuery(analysis,request),second=await S.runQuery(analysis,request);
  assert.ok(first.timings.queryingMs>0);assert.equal(second.reused,true);assert.deepEqual(first.records,second.records);assert.equal(count(),before+1);
  const other=A.normalize({principalId:'other',storyId:'cache',multiUser:true});await A.run(other,async()=>assert.equal(S.list().total,0));
});
test('a restarted client rejoins an accepted remote parse without reparsing or losing its generation', async () => {
  const CI=require('../lib/codeindex'),S=require('../lib/semantic-code'),source=path.join(home,'resume-source');fs.mkdirSync(source);fs.writeFileSync(path.join(source,'Orders.java'),'// SLOW_PARSE\nclass Orders {}');
  const idx=CI.build(source,'P/resume',{project:'P',repo:'resume',sha:'4'.repeat(40)});
  const code=`require('./lib/semantic-code').index({revisionKey:process.argv[1],waitMs:0}).then(()=>setInterval(()=>{},1000))`;
  const child=require('node:child_process').spawn(process.execPath,['-e',code,idx.revisionKey],{cwd:path.join(__dirname,'..'),env:process.env,stdio:'ignore'});
  let attempt;
  for(let i=0;i<750;i++){for(const name of fs.readdirSync(path.join(S.base(),'analyses')).filter(n=>n.endsWith('.tmp'))){const file=path.join(S.base(),'analyses',name,'attempt.json');if(fs.existsSync(file)){const candidate=JSON.parse(fs.readFileSync(file));if(candidate.processId===child.pid&&candidate.accepted)attempt=candidate;}}if(attempt)break;await new Promise(r=>setTimeout(r,20));}
  child.kill('SIGKILL');await new Promise(r=>child.once('close',r));assert.ok(attempt,'child did not journal its accepted attempt');
  const result=await S.index({revisionKey:idx.revisionKey,waitMs:30000});assert.equal(result.ready,true,JSON.stringify(result));assert.equal(result.analyses[0].id,attempt.id);
});
test('an approximate passport version overrides older index metadata that claimed an exact binding', async () => {
  const CI=require('../lib/codeindex'),S=require('../lib/semantic-code'),dir=path.join(home,'approx-source');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'Orders.java'),'class Orders {}');
  const lib=CI.build(dir,'P/approx-lib',{project:'P',repo:'approx-lib',sha:'5'.repeat(40)}),app=CI.build(dir,'P/approx-app',{project:'P',repo:'approx-app',sha:'6'.repeat(40),libs:[{index:lib.revisionKey,version:'missing-version',artifactId:'approx-lib',exactVersion:true}]});
  const passport={service:'approx',env:'dev',repo:{project:'P',repo:'approx-app',sha:'6'.repeat(40)},codeIndex:app.revisionKey,libraries:[{index:lib.revisionKey,version:'missing-version',artifactId:'approx-lib',exactVersion:false}],effective:{endpoints:[],calls:[],consumes:[],produces:[],tables:[]}};
  const file=path.join(home,'passports','approx','passport.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(passport));
  const resolved=await S.inputs({service:'approx'});assert.ok(resolved.dependencies.length);assert.ok(resolved.dependencies.every(d=>d.exact===false&&d.evidence==='approximate'));
});
test('dirty workspace snapshots keep their logical repository but cannot replace the committed default',async()=>{
 const CI=require('../lib/codeindex'),S=require('../lib/semantic-code'),W=require('../lib/workspace'),id='branch-draft',root=path.join(home,'work',id),sha='7'.repeat(40);
 fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(root,'Orders.java'),'class Orders {}');
 const committed=CI.build(root,'P/branch-source',{project:'P',repo:'branch-source',sha});
 const main=await S.index({revisionKey:committed.revisionKey,waitMs:30000});assert.equal(main.ready,true);
 require('../lib/util').writeJson(path.join(home,'cache/work',id+'.json'),{id,path:root,project:'P',repo:'branch-source',sha,owner:A.owner(),createdAt:new Date().toISOString(),dirty:true});
 W.write(id,'Orders.java',{content:'class Orders { int draft; }'});
 W.index(id);
 await assert.rejects(S.inputs({repo:'work/'+id,ref:'f'.repeat(64)}),e=>e.code==='DT_SEMANTIC_WORKSPACE_REF'&&/Omit ref/.test(e.message));
 const one=await S.index({repo:'work/'+id,waitMs:30000});assert.equal(one.analyses[0].repo,'P/branch-source');assert.equal(one.analyses[0].workspace,id);
 const first=await S.query({analysis:one.analyses[0].id});
 W.write(id,'Orders.java',{content:'class Orders { int revisedDraft; }'});
 const two=await S.index({repo:'work/'+id,waitMs:30000}),second=await S.query({analysis:two.analyses[0].id});
 assert.notEqual(two.analyses[0].id,one.analyses[0].id);assert.notEqual(first.results[0].id,second.results[0].id);
 assert.equal(S.resolve({repo:'P/branch-source'})[0].id,main.analyses[0].id);
 assert.equal((await S.query({analysis:one.analyses[0].id})).results[0].id,first.results[0].id);
 assert.equal((await S.index({repo:'P/branch-source',language:'java',versions:true})).analyses.every(a=>a.language==='java'),true);
});
test('workspace discovery joins a cold semantic parse and rejects a failed replacement',async()=>{
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},semantic:{url,token},tests:{waitMs:10}}));
  require('../lib/config').reload();
  const T=require('../lib/tools'),W=require('../lib/workspace'),{id}=await W.create({name:'cold'});
  const args={workspace:id,target:'Orders.java',joern:true};
  W.write(id,'Orders.java',{content:'// SLOW_PARSE\nclass Orders { public void create() {} }'});
  fs.unlinkSync(path.join(W.index(id).dir,'graph.json'));
  const start=await T.call('change_investigate',args);
  assert.equal(start.state,'running');
  const again=await T.call('change_investigate',{...args,job:start.job});
  assert.equal(again.state,'running');
  assert.equal(again.job,start.job);
  const completed=await require('../lib/jobs').find(start.job).promise;
  assert.equal(completed.state,'done',completed.error);
  const final=await T.call('change_investigate',{...args,job:start.job});
  assert.equal(final.analysis.joern,'ready');
  assert.equal(final.analysis.sourceDigest,W.index(id).sourceDigest);
  assert.ok(final.analysis.revisionSet);
  const boundaries={workspace:id,joern:true};
  let result=await T.call('service_boundaries',boundaries);
  while(result.state==='running')result=await T.call('service_boundaries',{...boundaries,job:result.job});
  assert.equal(result.state,'done',result.error);
  assert.equal(result.revisionSet,final.analysis.revisionSet);
  assert.ok(result.items.some(r=>r.source==='joern'&&r.target==='joern.orders'),JSON.stringify(result));
  W.write(id,'Orders.java',{content:'// FAIL_PARSE\nclass Orders { public void create() {} }'});
  await assert.rejects(require('../lib/workspace-analysis').prepare(id,{joern:true}),/failed|parse|Joern|exit/i);
});

test('precompiled Joern uses only matching named scripts and preserves argument boundaries',()=>{
  const {program,scriptDirectory}=require('../lib/semantic-worker');
  const classes=path.join(home,'classes'),config={classes,joern:'/opt/joern/joern-cli/joern'};
  const params={cpgPath:'/a graph',out:'/out',request:'/request',root:'/root',enrichedPath:'/cpg'};
  fs.mkdirSync(classes);
  for(const [name,entry] of [['query','DtQuery'],['flow-map','DtFlowMap'],['enrich-project','DtEnrich']]){
    fs.writeFileSync(path.join(classes,entry+'.class'),'stub');
    const digest=crypto.createHash('sha256').update(fs.readFileSync(path.join(scriptDirectory(),name+'.sc'))).digest('hex');
    fs.writeFileSync(path.join(classes,'scripts.json'),JSON.stringify({[name]:digest}));
    const [cmd,args]=program(config,name,params,512);
    assert.equal(cmd,'java');
    assert.ok(args.includes('-Xmx512m'));
    assert.deepEqual(args.slice(-5),[entry,'/a graph',...(name==='enrich-project'?['/cpg','/out']:['/out','/request']),'/root']);
    fs.writeFileSync(path.join(classes,'scripts.json'),'{}');
    assert.equal(program(config,name,params,512)[0],config.joern);
  }
  assert.throws(()=>program(config,'../unknown',params,512),/Unknown Joern/);
});

test('warm JVM slots bound memory, isolate owners and retire cancelled or idle processes',async t=>{
  const {Pool}=require('../lib/semantic-jvm');
  const folder=path.join(home,'session');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,'DtSession.class'),'stub');
  const fake=path.join(folder,'java');
  fs.writeFileSync(fake,`#!/bin/sh
exec "${process.execPath}" -e 'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{if(JSON.parse(line)[0]!=="wait")console.log(JSON.stringify({pid:process.pid}));});'
`,{mode:0o755});
  const old=process.env.PATH;
  process.env.PATH=folder+path.delimiter+old;
  const cfg={...options,classes:folder,reuse:true,idleMs:150};
  const pool=new Pool(cfg);
  t.after(async()=>{process.env.PATH=old;await pool.close();});
  assert.equal(new Pool({...cfg,totalMemoryMb:128}).enabled,false);
  const grant=owner=>pool.acquire('query',owner,128,folder,true);
  const first=await grant('alice');
  const controller=new AbortController();
  const result=await first.run(['test'],controller.signal);
  assert.equal(await grant('alice'),undefined,'a busy session cannot be reassigned');
  pool.release(first);
  const again=await grant('alice');
  assert.equal((await again.run(['test'],controller.signal)).pid,result.pid);
  pool.release(again);
  const next=await grant('bob');
  assert.ok(first.dead);
  assert.notEqual((await next.run(['test'],controller.signal)).pid,result.pid);
  const pending=next.run(['wait'],controller.signal);
  controller.abort(Error('cancelled'));
  await assert.rejects(pending,/cancelled/);
  await next.closed;
  pool.release(next);
  const replacement=await grant('bob');
  assert.notEqual(replacement,next);
  pool.release(replacement);
  await replacement.closed;
  assert.ok(replacement.dead);
});

test('service queries prefer the composite over duplicate standalone library generations',t=>{
  const S=require('../lib/semantic-code'),passport=require('../lib/passport');
  const app={repo:'P/shop',revisionKey:'shop-pin',sha:'a'.repeat(40)};
  const lib={repo:'P/starter',revisionKey:'starter-pin',sha:'b'.repeat(40)};
  t.mock.method(passport,'load',()=>({codeIndex:app.revisionKey,libraries:[{index:lib.revisionKey}]}));
  const publish=(source,stamp)=>{
    const id=crypto.randomBytes(32).toString('hex')+'-'+crypto.randomBytes(16).toString('hex');
    const dir=path.join(S.base(),'analyses',id);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({...source,owner:A.owner(),id,language:'java',builtAt:stamp}));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return id;
  };
  const id=publish({...app,sources:[app,lib]},'2026-01-01');
  const standalone=publish(lib,'2026-01-02');
  assert.deepEqual(S.resolve({service:'shop'}).map(m=>m.id),[id]);
  assert.equal(S.resolve({analysis:standalone})[0].id,standalone);
});

test('Joern service snapshots pin two Git branches and dirty workspace contents, replay without fetching and preserve aliases',async t=>{
 fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},semantic:{url,token,waitMs:30000}}));require('../lib/config').reload();
 const G=require('../lib/git'),T=require('../lib/tools'),CI=require('../lib/codeindex'),S=require('../lib/semantic-code');
 const root=path.join(home,'service-remote'),repo='P/snap',service='snap-service';
 fs.mkdirSync(root);
 const git=(...args)=>require('child_process').execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
 git('init','-q','-b','master');
 const commit=text=>{fs.writeFileSync(path.join(root,'Orders.java'),text);git('add','.');git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','version');return git('rev-parse','HEAD');};
 const sha=commit('class Orders { int oldValue; }');
 const initial=CI.build(root,repo,{project:'P',repo:'snap',sha});
 git('checkout','-qb','feature/test');const head=commit('class Orders { int newValue; }');
 const write=require('../lib/util').writeJson;
 write(path.join(require('../lib/passport').DIR,service,'passport.json'),{service,repo:{project:'P',repo:'snap',sha},codeIndex:initial.revisionKey});
 const fetchRef=G.fetchRef;
 let fetches=0;
 t.mock.method(G,'fetchRef',async(project,slug,ref,opts)=>{fetches++;return fetchRef(project,slug,ref,{...opts,url:root});});
 const done=async(name,args)=>{
   const start=await T.call(name,args);
   const r=await T.call(name,{job:start.job,waitMs:30000});
   assert.equal(r.state,'done',JSON.stringify(r.error));assert.ok(r.view);return r;
 };
 const first=await done('joern_service',{service,branch:'master'});
 assert.equal(first.snapshots[0].sha,sha);
 const before=first.snapshots[0].analysis;
 const separate=await done('joern_service',{service,branch:'feature/test'});
 const after=separate.snapshots[0].analysis;
 assert.notEqual(before,after);
 assert.equal(fetches,2);
 for(const branch of [before,after]){
   const reopened=await done('joern_service',{service,branch});
   assert.equal(reopened.snapshots[0].analysis,branch);
   assert.equal(reopened.snapshots[0].reused,true);
 }
 const pair=await done('joern_compare',{service,before,after});
 assert.equal(pair.snapshots[1].sha,head);assert.equal(pair.changes.changed,1);
 assert.equal(CI.load(repo).revisionKey,initial.revisionKey);
 assert.equal(S.list({repo}).total,0);
 assert.equal(S.resolve({repo}).length,0);
 const replay=await done('joern_compare',pair.replay);
 assert.deepEqual(replay.changes,pair.changes);assert.equal(fetches,2);
 const id='snapshot-work',dir=path.join(home,'work',id);
 fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'Orders.java'),'class Orders { int draft; }');
 write(path.join(home,'cache/work',id+'.json'),{id,path:dir,project:'P',repo:'snap',sha,owner:A.owner(),createdAt:new Date().toISOString(),dirty:true});
 const dirty=await done('joern_compare',{service,before,workspace:id});
 assert.equal(dirty.snapshots[1].sha,sha);assert.equal(dirty.snapshots[1].workspace,id);
 assert.notEqual(dirty.snapshots[1].sourceDigest,dirty.snapshots[0].sourceDigest);
 const O=require('../lib/semantic-observations'),previous=process.env.DT_SEMANTIC_VALUES;
 process.env.DT_SEMANTIC_VALUES='1';
 t.after(()=>{if(previous===undefined)delete process.env.DT_SEMANTIC_VALUES;else process.env.DT_SEMANTIC_VALUES=previous;});
 const report=(nonce,digest,n)=>({nonce,digest,report:{version:1,nonce,cases:[{id:'p',action:{method:'submit',input:[1],returned:1},quietMs:500,
   effects:{'table sales.orders':[{op:'insert',before:null,after:{state:n}}]}}]}});
 const analysis={libraryGraphComplete:true,revisionSet:dirty.snapshots[1].revisionSet,sourceDigest:O.digest(dir)};
 O.save(id,{base:{analysis,required:['table sales.orders']},candidate:{head:sha}},
   report('left',initial.sourceDigest,'draft'),report('right',analysis.sourceDigest,'view-only-sentinel'));
 fs.writeFileSync(path.join(dir,'Orders.java'),'class Orders { int later; }');
 const mapped=await done('joern_service',{service,branch:before,target:'create'});
 assert.equal(mapped.views.length,1);
 const traced=await done('joern_compare',{...dirty.replay,target:'create',sink:'kafka:joern.orders'});
 assert.equal(traced.views.length,1,JSON.stringify(traced.warnings));
 const R=require('../lib/results');
 assert.equal(R.load(R.referenceId(traced.views[0].view)).view,'semantic-path-trace');
 fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}}}));require('../lib/config').reload();
 const frozen=await done('joern_compare',dirty.replay);
 assert.equal(frozen.snapshots[1].sourceDigest,dirty.snapshots[1].sourceDigest);
 assert.equal(frozen.observedDifferences,1);
 assert(!JSON.stringify(frozen).includes('view-only-sentinel'));
 assert(JSON.stringify(R.load(R.referenceId(frozen.view)).data.observations).includes('view-only-sentinel'));
 const list=await T.call('joern_service',{service,list:true});
 assert.equal(list.snapshots.length,3);assert.ok(list.runs.some(run=>run.after===dirty.replay.after));
 assert.equal(fetches,2);
});
