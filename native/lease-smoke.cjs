// Runs inside the disposable Linux Docker / SSH acceptance fixture only.
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {execFileSync}=require('node:child_process');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const names=['plan','save','start','status','bindings','control','logs','request'].map(n=>'service_env_'+n);
async function exercise({tool,restart,disconnect,key}) {
  const call=(name,args,story)=>tool('service_env_'+name,args,story);
  const poll=async(id,state,generation=1)=>{
    for(let i=0;i<180;i++){
      const v=await call('status',{id});
      if(v.state===state && v.generation===generation)return v;
      assert(v.state!=='failed' && (state==='stopped' || v.state!=='cleanup_pending'),JSON.stringify(v));
      await delay(500);
    }
    throw Error('Timed out waiting for lease '+state);
  };
  const catalog=await call('plan',{version:2});
  assert.equal(catalog.templates.length,2);
  assert(catalog.templates.every(t=>t.available && t.imageId.startsWith('sha256:')));
  const pg={version:2,worker:'lab',name:'feature',template:'postgres',ttl_ms:300000};
  const redis={...pg,name:'branch',template:'redis-cache'};
  await assert.rejects(call('plan',{definition:{...pg,mount:'/tmp'}}));
  const plan=await call('plan',{definition:pg});
  assert.equal(plan.plan.binding,'postgres');
  assert.equal((await call('status',{version:2})).runs.length,0);
  const save=(definition,expected_revision=null)=>call('save',{definition,expected_revision});
  const first=await save(pg);
  const second=await save(redis);
  await assert.rejects(save(pg),/revision conflict/);
  const start=(definition,idempotency_key)=>call('start',{definition,idempotency_key});
  const [a,b]=await Promise.all([start(first.id,'pg'),start(second.id,'cache')]);
  assert.equal((await start(first.id,'pg')).id,a.id);
  await assert.rejects(start(first.id,'cache'),/idempotency/);
  await assert.rejects(start(second.id,'extra'),/limit/);
  await Promise.all([poll(a.id,'ready'),poll(b.id,'ready')]);
  const locate=(id)=>docker('ps','-q','--filter','label=dt.lease='+id);
  const control=(v,action,options)=>call('control',{id:v.id,expected_generation:v.generation,action,...options});
  const observe=(v,object)=>call('request',{kind:'observe',id:v.id,expected_generation:v.generation,object});
  const bind=(v)=>call('bindings',{id:v.id});
  const [left,right]=await Promise.all([bind(a),bind(b)]);
  assert.equal(left.service_lease.binding,'postgres');
  assert.equal(right.service_lease.binding,'redis');
  assert.equal((await call('status',{id:b.id},'second-story')).id,b.id);
  const denied=await fetch('http://127.0.0.1:14100/v1/environments',{method:'POST',
    headers:{authorization:'Bearer '+key,'content-type':'application/json'},
    body:JSON.stringify({owner:'a'.repeat(64),action:{op:'status',id:a.id}})});
  assert.equal(denied.status,400);
  const metadata=JSON.stringify(await call('status',{id:a.id}));
  assert(!metadata.includes('claim') && !metadata.includes('password') && !metadata.includes('owner'));
  const pgContainer=locate(a.id);
  docker('exec','--user','postgres',pgContainer,'psql','-U','dt','-d','dt','-c','CREATE TABLE sample AS SELECT 1 AS value');
  assert.equal((await observe(a,'sample')).evidence.value,1);
  const {id:workspace}=await tool('workspace_create',{name:'leased'});
  const run=(ref,content)=>tool('test_run',{workspace,target:ref.target,service_lease:ref.service_lease,
    ...(content && {files:[{path:'app.test.cjs',content,expected_revision:null}]})});
  await assert.rejects(run({...right,target:'lab-pg'}),/lab-offline/);
  const result=await run(right,`
    const assert=require('node:assert/strict'),net=require('node:net');
    require('node:test')('write only in the private lease',async()=>{
      assert.equal(process.env.REDIS_URL,'redis://redis:6379');
      assert.equal(process.env.DATABASE_URL,undefined);
      const s=net.connect(6379,'redis');
      const [data]=await new Promise((ok,fail)=>{
        s.on('error',fail);s.once('data',d=>ok([d]));s.write('SET marker 42\\r\\n');
      });
      s.end();assert.match(data.toString(),/OK/);
    });`);
  assert.equal(result.outcome,'passed',JSON.stringify(result));
  assert.deepEqual(result.execution.host.serviceLease,right.service_lease);
  assert.equal((await observe(b,'marker')).evidence.value,1);
  await restart();
  await Promise.all([poll(a.id,'ready'),poll(b.id,'ready')]);
  assert.equal(locate(a.id),pgContainer);
  assert.equal((await observe(b,'marker')).evidence.value,1);
  assert.equal((await observe(a,'sample')).evidence.value,1);
  assert.equal((await start(first.id,'pg')).id,a.id);
  await control(b,'reset');
  const next=await poll(b.id,'ready',2);
  assert.equal((await observe(next,'marker')).evidence.value,0);
  await assert.rejects(control(b,'stop'),/stale generation/);
  await assert.rejects(run(right),/Stale/);
  // A second network with just the public run label is not ours. A
  // stop must cancel the consumer but hold the dependency until unambiguous.
  const {id:pgWorkspace}=await tool('workspace_create',{name:'leasedpg'});
  const pgJob=tool('test_run',{workspace:pgWorkspace,target:left.target,service_lease:left.service_lease,files:[{
    path:'pg.test.cjs',expected_revision:null,content:`
      const net=require('node:net'),assert=require('node:assert/strict');
      require('node:test')('held postgres client',async()=>{
        assert(process.env.DATABASE_URL.includes('postgres:5432'));
        const s=net.connect(5432,'postgres');await require('node:events').once(s,'connect');
        await new Promise(resolve=>setTimeout(resolve,30000));s.end();
      });`
  }]}).catch(e=>({error:e.message}));
  const members=()=>Number(docker('network','inspect','--format','{{len .Containers}}',
    docker('network','ls','--filter','label=dt.lease='+a.id,'-q')));
  for(let i=0;i<80 && members()!==2;i++)await delay(250);
  assert.equal(members(),2);
  await assert.rejects(control(a,'reset'),/in use/);
  const decoy=docker('network','create','--internal','--label','dt.lease='+a.id,'foreign-'+a.id);
  try{
    await control(a,'stop');
    await poll(a.id,'cleanup_pending');
    assert.equal(docker('network','inspect','--format','{{.Id}}',decoy),decoy);
    assert.equal(locate(a.id),pgContainer);
    const cancelled=await pgJob;
    assert.match(JSON.stringify(cancelled),/cancel/i);
  }finally{docker('network','rm',decoy);}
  await poll(a.id,'stopped');
  assert.equal(locate(a.id),'');
  assert.equal((await call('logs',{id:a.id,lines:1})).events.length,1);
  assert.equal((await call('status',{id:a.id})).evidence.at(-1).value,1);
  console.log('Private lease bindings, independent observations, ownership, restart and reset passed');
  const short=await control(next,'renew',{ttl_ms:60000});
  await disconnect((short.expires-Math.floor(Date.now()/1000)+4)*1000);
  assert.equal(locate(b.id),'');
  await poll(b.id,'expired',2);
  assert.equal((await call('status',{version:2})).runs.length,2);
  console.log('Lease expiry and cleanup while laptop disconnected passed');
}
module.exports={names,exercise};
