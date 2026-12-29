// Opt-in integration test. Use a disposable Linux worker already running the
// matching build. No remote shell, installation, model or real VPN required.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {DT_PAIR_ALIAS:alias,DT_WORKER_TOKEN:key,DT_PAIR_UI_TOKEN:ui}=process.env;
assert(alias&&key?.length>=32,'Set DT_PAIR_ALIAS and DT_WORKER_TOKEN for a disposable worker');
const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'dt-pair-'));
const token=ui||randomBytes(32).toString('hex');
const story='pair-'+randomBytes(8).toString('hex');
const base=JSON.parse(fs.readFileSync(path.join(__dirname,'config.example.json')));
base.server.accessTokens[0].tools.push('execution_get','execution_list','execution_cancel');
delete base.execution.routes;
delete base.tests.targets['lab-orders'];
base.execution.workers.lab.hostAlias=alias;
base.tests.waitMs=600;
base.tests.timeoutMs=60000;
base.tools={enable:['all']};
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(base));
const bin=process.platform==='win32'?'dt.exe':'dt';
const binary=fs.existsSync(path.resolve(__dirname,'..',bin))?path.resolve(__dirname,'..',bin):
  path.resolve(__dirname,'target',process.env.DT_BUILD_PROFILE||'debug',bin);
let child,seq=0;
async function tool(name,args){
 const resp=await fetch('http://127.0.0.1:4001/mcp',{method:'POST',
  headers:{authorization:'Bearer '+token,'content-type':'application/json','x-dt-story':story},
  body:JSON.stringify({id:++seq,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}}),signal:AbortSignal.timeout(15000)});
 const body=await resp.json();
 if(!body.result||body.result.isError)throw Error(body.result?.content?.[0]?.text||JSON.stringify(body));
 return JSON.parse(body.result.content[0].text);
}
async function start(){
 child=spawn(binary,['up'],{stdio:'inherit',env:{...process.env,DT_HOME:home,DT_UI_TOKEN:token,DT_PORT:'14888',
   DT_CACHE_DIR:path.join(home,'cache'),DT_WORK_DIR:path.join(home,'work'),DT_NO_DOCTOR:'1',DT_LOG:'quiet'}});
 for(let i=0;i<80;i++){
  if(child.exitCode!==null)throw Error('Coordinator exited');
  try{
   const {probe}=await tool('test_targets',{probe:'lab-pg',profile:'node'});
   if(probe.ready)return;
   throw Error('Missing images: '+probe.missing.join(','));
  }catch(e){if(i===79)throw e;await delay(250)}
 }
}
async function stop(){
 if(child && child.exitCode===null){
  const done=once(child,'exit');child.kill('SIGINT');await done;
 }
 await delay(500);
}
async function waitFor(fn,check){
 for(let i=0;i<120;i++){
  const result=await fn();
  if(check(result))return result;
  await delay(250);
 }
 throw Error('Timed out waiting for run state');
}
async function main(){
 await start();
 const {id:workspace}=await tool('workspace_create',{name:'interrupt'});
 const common={workspace,target:'lab-pg'};
 const history=async()=> (await tool('test_run',{...common,remote_history:true})).runs;
 const result=await tool('test_run',{...common,tests:['pair.test.cjs'],files:[{
    path:'pair.test.cjs',expected_revision:null,content:`
    const assert=require('node:assert/strict');
    require('node:test')('remote Linux PostgreSQL',async()=>{
      assert.equal(process.platform,'linux');
      assert.equal(process.cwd(),'/src');
      assert.equal(process.env.DT_WORKER_TOKEN,undefined);
      assert.equal(require('node:fs').existsSync('/var/run/docker.sock'),false);
      const db=require('node:net').connect(5432,'postgres');
      await require('node:events').once(db,'connect');
      db.end();
      await new Promise(resolve=>setTimeout(resolve,7500));
    })`
 }]});
 assert.equal(result.state,'running',JSON.stringify(result));
 const before=await waitFor(history,r=>r.length===1 && r[0].state==='running');
 const run=before[0].run;
 assert.equal(before[0].job,result.job);
 assert.equal((await tool('job_get',{job:result.job})).remote.run,run);
 await stop();
 await start();
 const final=await waitFor(history,r=>r.length===1 && !r[0].active && r[0].reportState==='ready');
 assert.equal(final[0].run,run);
 assert.equal(final[0].state,'finished',JSON.stringify(final));
 const recovered=await tool('job_get',{job:result.job});
 assert.equal(recovered.state,'done');
 assert.equal(recovered.result.recovered,true);
 assert.equal(recovered.result.counts.passed,1);
 const resumed=await tool('test_run',{workspace,job:result.job});
 assert.equal(resumed.outcome,'passed');
 assert.equal(resumed.execution.host.run,run);
 assert.equal((await history()).length,1);
 const receipt=await tool('test_run',{...common,remote_run:run});
 assert.equal(receipt.code,0,JSON.stringify(receipt));
 assert(receipt.reports.some(r=>r.includes('remote Linux PostgreSQL')));
 assert.deepEqual(receipt.events.map(e=>e.state),['queued','running','finished']);
 assert.equal(receipt.cleanupPending,false);
 assert.equal(receipt.reportBundle.source,'coordinator');
 assert.match(receipt.reportBundle.sha256,/^[a-f0-9]{64}$/);
 console.log('Reconnected after coordinator restart, one remote build, one PostgreSQL test and three ordered events');
 const second=await tool('test_run',{...common,tests:['held.test.cjs'],files:[{
   path:'held.test.cjs',expected_revision:null,content:`
     require('node:test')('held',async()=>new Promise(resolve=>setTimeout(resolve,30000)))
   `
 }]});
 assert.equal(second.state,'running',JSON.stringify(second));
 const observed=await waitFor(history,r=>r.length===2 && r[0].state==='running');
 assert.equal(observed[0].generation,final[0].generation+1);
 const control={...common,remote_run:observed[0].run};
 const inspect=()=>tool('test_run',control);
 await waitFor(inspect,r=>r.message==='executing tests');
 const execution={id:'job:'+second.job};
 const active=await tool('execution_get',execution);
 assert.equal(active.remote.run,observed[0].run);
 await stop();
 await start();
 const restored=await tool('execution_get',execution);
 assert.equal(restored.state,'running');
 assert.equal(restored.canCancel,true);
 assert.equal(restored.remote.run,active.remote.run);
 assert.equal(restored.parentId,active.parentId);
 const startTime=Date.now();
 const response=await tool('execution_cancel',execution);
 assert.equal(response.canCancel,false);
 assert.equal(response.remote.run,active.remote.run);
 assert(['cancelling','cancelled'].includes(response.state),JSON.stringify(response));
 const cancelled=await waitFor(inspect,r=>r.state==='cancelled'&&!r.cleanupPending);
 const elapsed=Date.now()-startTime;
 assert.equal((await tool('job_get',{job:second.job})).state,'cancelled');
 assert.deepEqual(cancelled.events.map(e=>e.state),['queued','running','cancel_requested','cancelled']);
 assert.equal((await tool('test_run',{...common,remote_run:run})).reportBundle.sha256,receipt.reportBundle.sha256);
 const page=(await tool('execution_list',{limit:50,all:true})).executions;
 const matches=page.filter(e=>e.id===execution.id);
 assert.equal(matches.length,1);
 assert.equal(matches[0].state,'cancelled');
 assert.equal(matches[0].remote.cleanupPending,false);
 assert.equal(matches[0].remote.run,active.remote.run);
 assert.equal((await history()).length,2);
 console.log('Recovered execution cancellation and cleanup confirmed in '+elapsed+' ms');
 if(process.env.DT_PAIR_HOLD_MS)await delay(Math.min(180000,Number(process.env.DT_PAIR_HOLD_MS)));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await stop();fs.rmSync(home,{recursive:true,force:true})});
