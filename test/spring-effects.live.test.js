const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('real Spring proxy, JDBC, Kafka and HTTP observations through test_run and publication guard',{
  skip:!process.env.DT_TEST_MAVEN||!process.env.DT_TEST_PG_URL,timeout:240000
},async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-spring-live-'));
  const {DT_TEST_MAVEN:maven,DT_TEST_PG_URL:pg}=process.env;
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tests:{maven,env:{DT_TEST_PG_URL:pg}}}),{mode:0o600});
  const W=require('../lib/workspace'),T=require('../lib/tools'),G=require('../lib/git');
  try{
    const {id}=await W.create({name:'proxy'}),dir=W.checkId(id).path;
    fs.cpSync(path.join(__dirname,'fixtures/spring-effects'),dir,{recursive:true});
    await G.git(['add','.'],dir);
    await G.git(['commit','-qm','Reviewed adapter'],dir,['-c','user.name=dt','-c','user.email=dt@example.org']);
    const file='src/main/java/shop/Orders.java';
    fs.appendFileSync(path.join(dir,file),'\n');
    W.reindex(id);
    const run=async()=>{
      let result=await T.call('test_run',{workspace:id,tests:['shop.EffectsTest'],mode:'build',behavior:true});
      while(result.state==='running')result=await T.call('test_run',{workspace:id,job:result.job});
      return result;
    };
    const result=await run();
    assert.equal(result.outcome,'passed',JSON.stringify(result.behavior||result.error||result.tail||result.failures));
    assert.deepEqual(result.behavior.asserted,['http POST /record','kafka orders.audit','table audit_log']);
    assert.equal(result.behavior.cases,3);
    const candidate=await require('../lib/workspace-publication').candidate(id);
    require('../lib/task-investigation').verify({},id,candidate,result);
    const audit=path.join(dir,'src/main/java/shared/Audit.java');
    const original=fs.readFileSync(audit,'utf8');
    fs.writeFileSync(audit,original.replace('"orders.audit", order','"orders.audit", "wrong"'));
    W.reindex(id);
    const mutant=await run();
    assert.equal(mutant.outcome,'failed');
    assert.match(mutant.behavior.error,/mismatch for success/);
    assert.equal(mutant.counts.passed,1);
    fs.writeFileSync(audit,original);
    const service=path.join(dir,file);
    fs.writeFileSync(service,fs.readFileSync(service,'utf8').replace('public String selfCall','@Tracked\n    public String selfCall'));
    W.reindex(id);
    const leak=await run();
    assert.equal(leak.counts.passed,1);
    assert.equal(leak.outcome,'failed');
    assert.match(leak.behavior.error,/mismatch for self/);
  }finally{
    await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();
    fs.rmSync(home,{recursive:true,force:true});
  }
});
