// End-to-end test through the actual MCP gateway and packaged compatibility server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn,spawnSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {randomBytes} = require('node:crypto');
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-split-'));
const bench = process.argv.includes('--bench');
const token = randomBytes(32).toString('hex');
const config = {
  envs:{dev:{}}, tools:{enable:['all']},
  server:{securityProfile:'team',accessTokens:[{id:'lab-ui',role:'user',token}]},
  execution:{workers:{lab:{transport:'trusted-local',maxBuilds:2}}},
  tests:{webuiTarget:'lab',compileCheck:false,waitMs:45000,timeoutMs:60000,targets:{
    lab:{worker:'lab',kind:'local',principals:['lab-ui'],reviewed:true,gradleBuildCache:true,routes:[]},
    denied:{worker:'lab',kind:'local',principals:['other'],reviewed:true,routes:[]}
  }}
};
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(config));
const name=process.platform==='win32'?'dt.exe':'dt';
const packaged=path.resolve(__dirname,'..',name);
const bin=fs.existsSync(packaged)?packaged:path.resolve(__dirname,'target',process.env.DT_BUILD_PROFILE || 'debug',name);
let child;
let n=0;
const uri='http://127.0.0.1:4001';
async function call(name,args,story='smoke',user){
 const identity=user?{'x-openwebui-chat-id':story,'x-openwebui-user-id':user}:{'x-dt-story':story};
 const r=await fetch(uri+'/mcp',{method:'POST',headers:{'content-type':'application/json','authorization':'Bearer '+token,...identity},body:JSON.stringify({id:++n,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}}),signal:AbortSignal.timeout(90000)});
 const body=await r.json();
 assert(r.ok,JSON.stringify(body));
 if (body.result.isError) throw Error(body.result.content[0].text);
 return JSON.parse(body.result.content[0].text);
}
async function admin(route,cancel=false,story='smoke'){
 const r=await fetch('http://127.0.0.1:14888/api/admin/'+route,{
   method:cancel?'POST':'GET',headers:{authorization:'Bearer '+token,'x-dt-story':story,'content-type':'application/json'},
   ...(cancel && {body:'{}'}),signal:AbortSignal.timeout(10000)
 });
 const data=await r.json();
 if(!r.ok)throw Error(data.error||String(r.status));
 return data;
}
async function start(probe='lab'){
 child=spawn(bin,['up'],{stdio:'inherit',env:{...process.env,DT_HOME:home,DT_CACHE_DIR:path.join(home,'cache'),DT_WORK_DIR:path.join(home,'work'),DT_PORT:'14888',DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_PARENT_SECRET:'hidden'}});
 for(let i=0;i<100;i++){
  if(child.exitCode!==null)throw Error('Coordinator exited');
  // The registry can answer before the worker has opened its journal.
  try{
   const r=await call('test_targets',{probe,profile:'node'});
   if(r.probe.ready && !r.probe.connectedToDependencies)return;
  }catch(e){if(i===99)throw e}
  await delay(200);
 }
 throw Error('Failed to start');
}
async function stop(){
 if(child&&child.exitCode===null){child.kill('SIGINT');await new Promise(r=>child.once('exit',r))}
 await delay(300);
}
// Both test processes must have entered their CPU loop before measurement,
// and neither can finish until the last measured query returns.
async function benchmark(){
 const dir=path.join(home,'cache','dev');
 fs.mkdirSync(dir,{recursive:true});
 const size=20000;
 const lines=Array.from({length:size},(_,i)=>'pg orders sales.order_'+i+' ~1: id int, ref text');
 fs.writeFileSync(path.join(dir,'catalog.txt'),lines.join('\n')+'\n');
 async function query(i){
  const index=size-1-i;
  const start=performance.now();
  const response=await call('find',{env:'dev',q:'pg: order_'+index,limit:1});
  const elapsed=performance.now()-start;
  assert.deepEqual(response.result??response,[lines[index]]);
  return elapsed;
 }
 async function measure(){
  const samples=[];
  for(let i=0;i<30;i++)samples.push(await query(i));
  samples.sort((a,b)=>a-b);
  const percentile=p=>Math.round(samples[Math.ceil(samples.length*p)-1]*100)/100;
  return {samples:samples.length,p50Ms:percentile(0.5),p95Ms:percentile(0.95),maxMs:percentile(1)};
 }
 for(let i=0;i<5;i++)await query(i);
 const idle=await measure();
 const release=path.join(home,'release');
 const ready=[path.join(home,'left.ready'),path.join(home,'right.ready')];
 const builds=ready.map(async(marker,i)=>{
  const {id}=await call('workspace_create',{name:'bench'+i});
  return call('test_run',{workspace:id,target:'lab',tests:['load.test.cjs'],files:[
   {path:'load.test.cjs',expected_revision:null,content:`
     require('node:test')('bounded CPU load',()=>{
       const fs=require('node:fs'),z=require('node:zlib'),data=Buffer.alloc(262144,42);
       const until=Date.now()+25000;
       z.deflateSync(data);
       fs.writeFileSync(${JSON.stringify(marker)},'ready');
       while(!fs.existsSync(${JSON.stringify(release)})){
         if(Date.now()>until)throw Error('benchmark exceeded load window');
         z.deflateSync(data);
       }
     })`}
  ]});
 });
 let busy;
 try {
  for(let i=0;i<200 && !ready.every(p=>fs.existsSync(p));i++)await delay(50);
  assert(ready.every(p=>fs.existsSync(p)),'both test processes must be active');
  busy=await measure();
 } finally {
  fs.writeFileSync(release,'done');
  for(const result of await Promise.all(builds))assert.equal(result.outcome,'passed',JSON.stringify(result));
 }
 console.log(JSON.stringify({profile:'trusted-local',catalog:'text',lines:size,idle,twoNodeBuilds:busy}));
}
async function main(){
 if(!bench){
  const fresh=path.join(home,'pairing');
  fs.mkdirSync(fresh,{mode:0o700});
  const init=()=>spawnSync(bin,['init','offline-host'],{env:{...process.env,DT_HOME:fresh},encoding:'utf8'});
  const first=init();
  assert.equal(first.status,0,first.stderr);
  assert.equal(first.stdout,'');
  const laptop=fs.readFileSync(path.join(fresh,'.env'),'utf8');
  assert(!/[a-f0-9]{64}/.test(first.stderr));
  assert(fs.existsSync(path.join(fresh,'pc-setup','.env.worker')));
  const generated=JSON.parse(fs.readFileSync(path.join(fresh,'config.json')));
  assert.equal(generated.execution.workers.lab.hostAlias,'offline-host');
  assert.equal(generated.execution.routes,undefined);
  assert.notEqual(init().status,0);
  assert(fs.readFileSync(path.join(fresh,'.env'),'utf8')===laptop);
 }
 await start();
 if(bench)return benchmark();
 await assert.rejects(call('test_targets',{probe:'denied'}),/principal|denied/i);
 for(const url of ['/admin','/api/admin/config','/mcp','/build'])assert.equal((await fetch(uri+url)).status,403);
 const {id:workspace}=await call('workspace_create',{name:'sample'});
 assert(workspace);
 const userWork=path.join(home,'work','_stories');
 const dir=path.join(userWork,fs.readdirSync(userWork)[0],workspace);
 fs.writeFileSync(path.join(dir,'.env'),'DT_SECRET=not-for-transfer');
 await assert.rejects(call('test_run',{workspace,target:'local'}),/native worker/);
 const request={workspace,target:'lab',tests:['a.test.cjs']};
 const files=[{expected_revision:null,path:'a.test.cjs',content:`const test=require('node:test'),a=require('node:assert/strict');test('isolated',()=>{a.equal(process.env.DT_PARENT_SECRET,undefined);a.equal(process.env.DT_WORKER_TOKEN,undefined);a.equal(require('fs').existsSync('.env'),false);a.equal(1,1)})`}];
 await assert.rejects(call('test_run',{...request,target:'denied',files}),/principal|denied/i);
 const green=await call('test_run',{...request,files});
 assert.equal(green.outcome,'passed',JSON.stringify(green));
 assert.equal(green.counts.passed,1);
 const run=green.execution.host.run;
 const admission=green.execution.host.admission;
 assert.deepEqual(admission.requested,{slots:1,memoryMib:3072,cpuMillis:2000});
 assert(Number.isSafeInteger(admission.queueMs) && admission.queueMs>=0);
 const {probe}=await call('test_targets',{probe:'lab',profile:'node'});
 assert.equal(probe.admission.fits,true);
 assert.deepEqual(probe.admission.requested,admission.requested);
 const retained={id:green.view,path:'/cases',aggregate:'count',where:{status:'passed'}};
 const evidence=await call('result_read',retained);
 assert.equal(evidence.value,1);
 assert.equal(evidence.sourceView,green.view);
 assert.equal(evidence.retainedComplete,true);
 assert.equal(evidence.sourceComplete,false);
 await assert.rejects(call('result_read',retained,'other'),/unavailable/);
 const job={job:green.job};
 const original=await call('job_get',job);
 assert.equal(original.state,'done');
 assert.equal(original.remote.run,run);
 assert.deepEqual(original.remote.admission,admission);
 assert.equal(original.result.execution.host.run,run);
 assert(!original.result.recovered);
 const execution={id:original.executionId};
 const executionPage=async story=>(await call('execution_list',{limit:100,all:true},story)).executions;
 const first=await call('execution_get',execution);
 assert.equal(first.state,'done');
 assert.equal(first.canCancel,false);
 assert.equal(first.remote.run,run);
 assert(first.parentId && first.registryRevision);
 assert.equal(first.remote.reportState,'ready');
 assert.equal(first.owner.tools,undefined);
 assert.equal((await executionPage()).filter(e=>e.id===execution.id).length,1);
 assert.equal((await call('execution_list',{limit:1})).executions.length,1);
 assert(!(await executionPage('other')).some(e=>e.remote));
 await assert.rejects(call('execution_get',execution,'other'),/not found/i);
 for(const name of ['execution_get','execution_cancel']){
  await assert.rejects(call(name,execution,'smoke','different-user'),/not available|not found|denied/i);
 }
 const hidden=await call('execution_list',{limit:100,all:true},'smoke','different-user');
 assert(!hidden.executions.some(e=>e.id===execution.id));
 await assert.rejects(call('execution_cancel',execution,'other'),/no execution|not found/i);
 await assert.rejects(admin('execution/'+execution.id,false,'other'),/not found/i);
 assert.equal((await admin('execution/'+execution.id)).remote.run,run);
 assert.equal((await admin('job/'+green.job)).remote.run,run);
 assert.equal((await admin('jobs')).find(j=>j.id===green.job).remote.run,run);
 await assert.rejects(call('job_get',job,'other'),/not found/i);
 await assert.rejects(call('job_cancel',job,'other'),/no job|not found/i);
 await assert.rejects(call('test_run',{...job,workspace:'other'}),/different workspace/);
 await assert.rejects(call('test_run',{...job,workspace,target:'denied'}),/Poll with job only/);
 assert.equal(green.execution.host.uploaded,1);
 assert.match(green.execution.host.reportBundle.sha256,/^[a-f0-9]{64}$/);
 assert.equal(green.execution.host.reportBundle.parts,1);
 const next=await call('test_run',request);
 assert.equal(next.execution.host.uploaded,0);
 assert.notEqual(next.execution.host.run,run);
 const inspect={workspace,target:'lab',remote_run:run};
 const list={workspace,target:'lab',remote_history:true};
 const saved=await call('test_run',list);
 assert.deepEqual(saved.runs.map(r=>r.generation),[2,1]);
 assert.deepEqual(saved.runs.map(r=>r.job),[next.job,green.job]);
 assert(saved.runs.every(r=>r.acknowledged&&!r.active&&r.state==='finished'&&r.reportState==='ready'));
 await assert.rejects(call('test_run',list,'other'));
 await assert.rejects(call('test_run',inspect,'other'));
 const history=await call('test_run',inspect);
 assert.equal(history.state,'finished');
 assert.deepEqual(history.events.map(e=>e.state),['queued','running','finished']);
 assert.equal(history.nextAfter,3);
 assert.equal(history.reportBundle.source,'coordinator');
 assert.equal(history.reportBundle.sha256,green.execution.host.reportBundle.sha256);
 assert.deepEqual((await call('test_run',{...inspect,remote_after:3})).events,[]);
 if(process.platform!=='win32'){
  await stop();
  // Replace only this fixture's disposable worker store. The laptop must
  // still be able to serve the original receipt without worker access.
  fs.renameSync(path.join(home,'cache','native-worker'),path.join(home,'retired-worker'));
  // Expire the Node job projection too. Only the Rust journal and receipts remain.
  const state=path.join(home,'cache','state');
  if(fs.existsSync(state))fs.renameSync(state,path.join(home,'retired-state'));
  const stories=path.join(home,'cache','_stories');
  for(const entry of fs.existsSync(stories)?fs.readdirSync(stories):[]){
   const file=path.join(home,'cache','_stories',entry,'_jobs.json');
   if(fs.existsSync(file))fs.renameSync(file,file+'.retired');
  }
  await start();
  const recovered=await call('job_get',job);
  assert.deepEqual(recovered.remote.admission,admission);
  assert.deepEqual(recovered.result.execution.host.admission,admission);
  const resumedExecution=await call('execution_get',execution);
  assert.deepEqual(resumedExecution,first);
  assert.equal((await call('execution_cancel',execution)).state,'done');
  assert.equal((await executionPage()).find(e=>e.id===execution.id).remote.run,run);
  const runtime=await admin('runtime');
  assert.equal(runtime.executions.find(e=>e.id===execution.id).remote.run,run);
  assert.equal(runtime.jobs.find(j=>j.id===green.job).remote.run,run);
  assert.equal((await admin('execution/'+execution.id+'/cancel',true)).state,'done');
  assert.equal((await admin('job/'+green.job+'/cancel',true)).state,'done');
  assert.equal((await call('test_run',list)).runs.length,2);
  assert.equal(recovered.remote.run,run);
  assert.equal((await call('result_read',retained)).value,1);
  assert.equal(recovered.result.recovered,true);
  assert.deepEqual(recovered.result.counts,green.counts);
  assert.equal(recovered.result.execution.manifestSha256,green.execution.manifestSha256);
  const resumedJob=await call('test_run',{workspace,...job});
  assert.equal(resumedJob.outcome,'passed');
  assert.equal((await call('test_run',job)).outcome,'passed');
  await assert.rejects(call('test_run',job,'other'),/not found/i);
  assert.equal(resumedJob.execution.host.run,run);
  assert.equal((await call('job_cancel',job)).state,'done');
  await assert.rejects(call('job_get',job,'other'),/not found/i);
  const resumed=await call('test_run',{...inspect,remote_after:2});
  assert.equal((await call('test_run',list)).runs[1].run,run);
  assert.equal(resumed.state,'finished');
  assert.deepEqual(resumed.events.map(e=>e.state),['finished']);
  assert.equal(resumed.nextAfter,3);
  assert.deepEqual(resumed.reports,history.reports);
  assert.equal(resumed.reportBundle.source,'coordinator');
  await assert.rejects(call('test_run',inspect,'other'));
 }
 const red=await call('test_run',{...request,tests:['fail.test.cjs'],files:[{expected_revision:null,path:'fail.test.cjs',content:"require('node:test')('red',()=>require('assert').equal(1,2))"}]});
 assert.equal(red.outcome,'failed',JSON.stringify(red));
 assert.equal(red.counts.failed,1);
 // This local-only fixture uses two marker files to prove overlap without timing a speedup.
 const peer=await call('workspace_create',{name:'peer'});
 const paired=async (ws,me,other)=>call('test_run',{workspace:ws,target:'lab',tests:['pair.test.cjs'],files:[
  {expected_revision:null,path:'pair.test.cjs',content:`
    const fs=require('node:fs');
    require('node:test')('parallel workers',async()=>{
      fs.writeFileSync(${JSON.stringify(path.join(home,me))},'ready');
      for(let i=0;i<200;i++){
        if(fs.existsSync(${JSON.stringify(path.join(home,other))}))return;
        await new Promise(r=>setTimeout(r,50));
      }
      throw Error('independent jobs did not overlap')
    })`}
 ]});
 const pair=await Promise.all([paired(workspace,'a','b'),paired(peer.id,'b','a')]);
 for(const result of pair)assert.equal(result.outcome,'passed',JSON.stringify(result));
 for(const mode of ['job','execution','admin']){
  const filename=mode+'.test.cjs';
  const pending=call('test_run',{workspace,target:'lab',tests:[filename],files:[
   {expected_revision:null,path:filename,content:`
     require('node:fs').writeFileSync('running','');
     require('node:test')('blocked',async()=>new Promise(r=>setTimeout(r,20000)))`}
  ]});
  const work=path.join(home,'cache','native-worker','work');
  let slow;
  for(let i=0;i<150&&!slow;i++){
   slow=fs.readdirSync(work).find(id=>fs.existsSync(path.join(work,id,'src','running')));
   if(!slow)await delay(100);
  }
  assert(slow,'slow test did not start');
  const control={workspace,target:'lab',remote_run:slow};
  const active=(await call('test_run',list)).runs.find(r=>r.run===slow);
  assert.equal((await call('job_get',{job:active.job})).state,'running');
  await assert.rejects(call('job_cancel',{job:active.job},'other'),/no job|not found/i);
  const activeExecution={id:'job:'+active.job};
  assert.equal((await call('execution_get',activeExecution)).canCancel,true);
  await assert.rejects(call('execution_cancel',activeExecution,'other'),/no execution|not found/i);
  const cancel=mode==='job' ? await call('job_cancel',{job:active.job})
    : mode==='admin' ? await admin('execution/'+activeExecution.id+'/cancel',true)
    : await call('execution_cancel',activeExecution);
  assert.equal(cancel.remote.run,slow);
  if(mode!=='job')assert.equal(cancel.canCancel,false);
  assert(['cancelling','cancelled'].includes(cancel.state),JSON.stringify(cancel));
  const stopped=await pending;
  assert.match(stopped.error,/cancelled/);
  assert.equal((await call('job_get',{job:active.job})).state,'cancelled');
  const stoppedExecution=await call('execution_get',activeExecution);
  assert.equal(stoppedExecution.state,'cancelled');
  assert.equal(stoppedExecution.resources,0);
  assert.equal(stoppedExecution.remote.cleanupPending,false);
  const cancelled=await call('test_run',control);
  assert.equal(cancelled.state,'cancelled');
  assert.deepEqual(cancelled.events.map(e=>e.state),['queued','running','cancel_requested','cancelled']);
  assert(!fs.existsSync(path.join(work,slow)));
 }
 if(process.env.DT_GRADLE_SMOKE==='1'){
  const project=await call('workspace_create',{name:'gradle'});
  const files=[{expected_revision:null,path:'settings.gradle',content:"rootProject.name='dt-smoke'"}];
  if(process.env.DT_JUNIT_JAR && process.env.DT_HAMCREST_JAR){
   const checkout=path.join(path.dirname(dir),project.id);
   fs.copyFileSync(process.env.DT_JUNIT_JAR,path.join(checkout,'junit.jar'));
   fs.copyFileSync(process.env.DT_HAMCREST_JAR,path.join(checkout,'hamcrest.jar'));
   require('node:child_process').execFileSync('git',['add','-f','junit.jar','hamcrest.jar'],{cwd:checkout});
   files.push({expected_revision:null,path:'build.gradle',content:`plugins { id 'java' }
    dependencies { testImplementation files("junit.jar", "hamcrest.jar") }
    test { useJUnit() }`});
   files.push({expected_revision:null,path:'src/test/java/smoke/SmokeTest.java',content:`package smoke;
    public class SmokeTest {
      @org.junit.Test public void isolated() {
        System.out.println("execution-id=" + java.util.UUID.randomUUID());
        org.junit.Assert.assertNull(System.getenv("DT_WORKER_TOKEN"));
        org.junit.Assert.assertNull(System.getenv("DT_NATIVE_TOKEN"));
      }
    }`});
  }else{
   files.push({expected_revision:null,path:'build.gradle',content:`tasks.register("test") { doLast {
      assert System.getenv("DT_WORKER_TOKEN")==null
      def report=file("build/test-results/test/TEST-smoke.xml")
      report.parentFile.mkdirs()
      report.text='<testsuite><testcase classname="smoke" name="fromGradle"/></testsuite>'
    } }`});
  }
  await call('workspace_resume',{workspace:project.id});
  const g=await call('test_run',{workspace:project.id,files});
  assert.equal(g.outcome,'passed',JSON.stringify(g));
  assert.equal(g.counts.passed,1);
  if(files.length===3){
   const same={workspace:project.id,target:'lab',tests:['smoke.SmokeTest']};
   const second=await call('test_run',same);
   assert.equal(second.outcome,'passed',JSON.stringify(second));
   assert.equal(second.execution.host.uploaded,0);
   assert(second.execution.host.gradleCompileHits>0,JSON.stringify(second.execution.host));
   const observed=async run=>{
    const report=await call('test_run',{workspace:project.id,target:'lab',remote_run:run});
    return report.reports.join('').match(/execution-id=([a-f0-9-]{36})/)?.[1];
   };
   const before=await observed(g.execution.host.run),after=await observed(second.execution.host.run);
   assert(before&&after&&before!==after,'expected two distinct JUnit executions');
   const terminal={workspace:project.id,action:'run',command:'./gradlew test --tests smoke.SmokeTest',allow_build:true};
   const job=await call('workspace_terminal',terminal);
   const started=Date.now();
   let done;
   do {
    await delay(300);
    done=await call('workspace_terminal',{workspace:project.id,action:'read',job:job.job});
   } while(['running','queued'].includes(done.state) && Date.now()-started<90000);
   assert.equal(done.outcome,'passed',JSON.stringify(done));
   assert.equal(done.counts.passed,1);
   console.log('Resumed workspace and Gradle wrapper terminal tests passed through MCP');
   const checkout=path.join(path.dirname(dir),project.id);
   fs.writeFileSync(path.join(checkout,files[2].path),files[2].content.replace('System.out.println','org.junit.Assert.fail'));
   const changed=await call('test_run',same);
   assert.equal(changed.outcome,'failed',JSON.stringify(changed));
   assert.equal(changed.counts.failed,1);
   const detail=await call('job_get',{job:changed.job});
   assert.equal(detail.result.outcome,'failed');
   assert.equal(detail.result.counts.failed,1);
   assert.equal(detail.remote.run,changed.execution.host.run);
   assert.equal(changed.execution.host.uploaded,1);
   console.log('Gradle cache verified with '+second.execution.host.gradleCompileHits+' cached compilation task(s), two unique JUnit executions and a failing one-file edit');
  }
  console.log('Gradle passed with '+(files.length===3?'JUnit':'synthetic report'));
 }
 if(process.platform!=='win32'){
  // A hot edit to the private pairing invalidates the running coordinator.
  // Never show a stale worker as usable or silently run the checkout locally.
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({...config,tests:{...config.tests,waitMs:4000}}));
  const stale=await call('test_targets',{});
  assert.equal(stale.configuration.current,false);
  assert.equal(stale.targets.find(t=>t.id==='lab').available,false);
  await assert.rejects(call('test_targets',{probe:'lab'}),/restart it with executor.ps1/);
  // Keep the same identity and job projection, revoke only the target grant.
  await stop();
  config.tests.targets.probe={...config.tests.targets.lab};
  config.tests.targets.lab.principals=['other'];
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(config));
  await start('probe');
  for(const name of ['execution_get','execution_cancel']){
   await assert.rejects(call(name,{id:'job:'+red.job}),/principal|denied/i);
  }
  assert(!(await executionPage()).some(e=>e.id==='job:'+red.job || e.remote));
  await assert.rejects(admin('execution/job:'+red.job),/principal|denied/i);
  assert(!(await admin('jobs')).some(j=>j.id===red.job));
  for(const name of ['job_get','job_cancel','test_run']){
   await assert.rejects(call(name,{job:red.job}),/principal|denied/i);
  }
 }
 console.log('Native MCP smoke passed');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await stop();fs.rmSync(home,{recursive:true,force:true})});
