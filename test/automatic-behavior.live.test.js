const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('unmodified Spring production project without tests or contracts gets isolated behavioral regression checks',{
  skip:!process.env.DT_TEST_MAVEN||!process.env.DT_TEST_PG_URL,timeout:600000
},async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-blank-'));
  const {DT_TEST_MAVEN:maven,DT_TEST_PG_URL:pgUrl}=process.env;
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tests:{maven,pgUrl,offline:true}}),{mode:0o600});
  const W=require('../lib/workspace'),T=require('../lib/tools'),G=require('../lib/git');
  try{
    const {id}=await W.create({name:'clean-app'}),dir=W.checkId(id).path;
    const source=path.join(__dirname,'fixtures/spring-effects');
    fs.cpSync(path.join(source,'src/main'),path.join(dir,'src/main'),{recursive:true});
    const pom=fs.readFileSync(path.join(source,'pom.xml'),'utf8').split('\n').filter(l=>!l.includes('<scope>test')).join('\n');
    fs.writeFileSync(path.join(dir,'pom.xml'),pom);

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
    assert.deepEqual(result.behavior.asserted,['http POST /record','kafka orders.audit','table audit_log']);
    assert.equal(result.behavior.level,'generated-regression');
    assert.equal(result.behavior.cases,4);
    assert.equal(await G.git(['status','--porcelain'],dir),'');
    assert.equal(fs.existsSync(path.join(dir,'src/test')),false);
    assert.equal(fs.readFileSync(path.join(dir,'pom.xml'),'utf8'),pom);
    const service=path.join(dir,'src/main/java/shop/Orders.java');
    const original=fs.readFileSync(service,'utf8');
    fs.writeFileSync(service,original.replace('return order;', 'return order.toString();'));
    const measured=await run(true);
    assert.equal(measured.outcome,'passed',JSON.stringify(measured.behavior));
    assert.equal(measured.coverage?.summary?.fullyCovered,true,JSON.stringify(measured.coverage?.gaps));
    fs.writeFileSync(service,original.replace('public String selfCall','@Tracked\n    public String selfCall'));
    const leaked=await run();
    assert.equal(leaked.outcome,'failed');
    assert.match(leaked.behavior.error,/mismatch/);
    fs.writeFileSync(service,original);
    const audit=path.join(dir,'src/main/java/shared/Audit.java');
    fs.writeFileSync(audit,fs.readFileSync(audit,'utf8').replace('"orders.audit", order','"orders.audit", "wrong"'));
    const mutant=await run();
    assert.equal(mutant.outcome,'failed',JSON.stringify(mutant.behavior));
    assert.match(mutant.behavior.error,/mismatch/);
    assert.ok(!fs.readdirSync(path.dirname(dir)).some(f=>f.startsWith('.dt-probe-')));
  }finally{
    await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();
    fs.rmSync(home,{recursive:true,force:true});
  }
});
