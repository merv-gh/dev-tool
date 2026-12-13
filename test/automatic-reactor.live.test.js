const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('clean reactor activates conditional starter advice, verifies binary Kafka and reseeded SQL',{
  skip:!process.env.DT_TEST_MAVEN||!process.env.DT_TEST_PG_URL,timeout:600000
},async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-reactor-'));
  const {DT_TEST_MAVEN:maven,DT_TEST_PG_URL:pgUrl}=process.env;
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tests:{maven,pgUrl,offline:true}}),{mode:0o600});
  const W=require('../lib/workspace'),T=require('../lib/tools'),G=require('../lib/git');
  try{
    const {id}=await W.create({name:'clean-app'}),dir=W.checkId(id).path;
    fs.cpSync(path.join(__dirname,'fixtures/spring-reactor'),dir,{recursive:true});
    await G.git(['add','.'],dir);
    await G.git(['commit','-qm','Initial production sources'],dir,['-c','user.name=dt','-c','user.email=dt@example.org']);
    const meta=path.join(home,'cache/work',id+'.json');
    fs.writeFileSync(meta,JSON.stringify({...W.checkId(id),sha:await G.git(['rev-parse','HEAD'],dir)}));
    const run=async(coverage=false)=>{
      W.reindex(id);
      let result=await T.call('test_run',{workspace:id,behavior:true,coverage,mode:'build'});
      while(result.state==='running')result=await T.call('test_run',{workspace:id,job:result.job});
      return result;
    };
    let scenario=await T.call('scenario_run',{workspace:id,view:false});
    while(scenario.state==='running')scenario=await T.call('scenario_run',{job:scenario.job});
    assert.equal(scenario.ok,true,JSON.stringify(scenario.error||scenario.gaps));
    const result=scenario.result;
    assert.equal(result.outcome,'passed',JSON.stringify(result.behavior||result.error||result.tail));
    assert.deepEqual(result.behavior.asserted,['http POST ledger.invalid/record','kafka orders.audit','table orders']);
    assert.equal(result.behavior.level,'generated-regression');
    assert.equal(result.behavior.cases,4);
    assert.equal(await G.git(['status','--porcelain'],dir),'');
    assert.equal(fs.existsSync(path.join(dir,'app/src/test')),false);
    const serializer=path.join(dir,'common/src/main/java/shared/BinarySerializer.java');
    const original=fs.readFileSync(serializer,'utf8');
    // Both bytes decode to U+FFFD under lossy UTF-8 comparison.
    fs.writeFileSync(serializer,original.replace('0xff','0xfe'));
    const binary=await run();
    assert.equal(binary.outcome,'failed',JSON.stringify(binary.behavior));
    assert.match(binary.behavior.error,/mismatch.*kafka orders.audit/);
    fs.writeFileSync(serializer,original);
    const audit=path.join(dir,'common/src/main/java/shared/Audit.java');
    const code=fs.readFileSync(audit,'utf8');
    fs.writeFileSync(audit,code.replace('status, order);','"wrong", order);'));
    const changed=await run();
    assert.equal(changed.outcome,'failed',JSON.stringify(changed.behavior));
    assert.match(changed.behavior.error,/mismatch.*table orders/);
    fs.writeFileSync(audit,code.replace('status, order);','status.toString(), order);'));
    const measured=await run(true);
    assert.equal(measured.outcome,'passed',JSON.stringify(measured.behavior));
    assert.equal(measured.coverage?.summary?.fullyCovered,true,JSON.stringify(measured.coverage?.gaps));
    assert.ok(!fs.readdirSync(path.dirname(dir)).some(f=>f.startsWith('.dt-probe-')));
  }finally{
    await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();
    fs.rmSync(home,{recursive:true,force:true});
  }
});
