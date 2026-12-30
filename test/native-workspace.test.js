const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const home = fs.mkdtempSync(path.join(os.tmpdir(),'dt-paired-workspace-'));
for (const k of Object.keys(process.env)) if (k.startsWith('DT_')) delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_NATIVE_URL:'http://127.0.0.1:12345',DT_NATIVE_TOKEN:'fixture',
  DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_UI_TOKEN:'fixture-ui-credential-123456789'});
const cfg=structuredClone(require('../native/config.example.json'));
cfg.tests.waitMs=20000;
cfg.tests.webuiTarget='lab-offline';
delete cfg.server.accessTokens[0].tools;
const save=()=>fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(cfg));
save();
const A=require('../lib/access'), W=require('../lib/workspace'), tools=require('../lib/tools'), jobs=require('../lib/jobs');
const who={principalId:'lab-ui',storyId:'selected',multiUser:true,role:'user',webui:{chat:'selected',user:'test'},envs:['dev']};
test.after(async()=>{await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});
test('paired WebUI runs resumed Gradle workspaces with the default PC worker, including terminal aliases',async t=>A.run(who,async()=>{
  const builds=[];
  let current=true;
  t.mock.method(global,'fetch',async(url,options)=>{
    if(url.endsWith('/configuration'))return Response.json({current});
    if(url.endsWith('/probe'))return Response.json({ready:true,testcontainers:JSON.parse(options.body).tool==='gradle'});
    if(url.includes('/job/'))return Response.json(null);
    if(url.endsWith('/build')){
      const body=JSON.parse(options.body);
      builds.push(body);
      return Response.json({files:3,uploaded:3,manifest:'sample',generation:1});
    }
    assert.match(url,/\/run\//);
    return Response.json({state:'finished',message:'complete',output:'BUILD SUCCESSFUL',elapsed_ms:100,code:0,
      cases:[{class:'demo.PriceTest',name:'prices',status:'passed'}]});
  });
  const {id:workspace}=await W.create({name:'gradle'});
  W.write(workspace,'build.gradle',{content:"plugins { id 'java' }"});
  W.write(workspace,'src/test/java/demo/PriceTest.java',{content:'package demo;\npublic class PriceTest { @Test public void prices() {} }'});
  await tools.call('workspace_resume',{workspace});
  const targets=await tools.call('test_targets');
  assert.equal(targets.defaultTarget,'lab-offline');
  assert.equal(targets.configuration.current,true);
  assert.equal(targets.access.tools.test_run,'enabled');
  assert.equal(targets.access.role,'user');
  assert.equal(targets.targets.find(t=>t.id==='lab-offline').testcontainers,undefined);
  for (const profile of ['gradle','node']) {
    const checked=await tools.call('test_targets',{probe:'lab-offline',profile});
    assert.equal(checked.probe.testcontainers,profile==='gradle');
    assert.equal(checked.targets.find(t=>t.id==='lab-offline').testcontainers,profile==='gradle');
  }
  const schemas=await tools.schemas();
  const schema=schemas.find(s=>s.name==='test_run');
  assert.ok(schema);
  for(const key of ['coverage','behavior','joern','db','fixture_path'])assert.equal(schema.inputSchema.properties[key],undefined);
  assert.doesNotMatch(require('../lib/model-tools').compact(schema).description,/behavior=true/);
  current=false;
  await assert.rejects(tools.call('test_run',{workspace,files:[{path:'stale.txt',expected_revision:null,content:'do not write'}]}),/restart it with/);
  assert.equal(fs.existsSync(path.join(W.checkId(workspace).path,'stale.txt')),false);
  current=true;
  const run=await tools.call('test_run',{workspace});
  assert.equal(run.outcome,'passed',JSON.stringify(run));
  assert.equal(run.coverage,undefined);
  assert.equal(builds[0].target,'lab-offline');
  assert.deepEqual(builds[0].selectors,[]);
  const compat=await tools.call('test_run',{workspace,tests:['PriceTest'],mode:'fast',coverage:true});
  assert.equal(compat.outcome,'passed',JSON.stringify(compat));
  assert.equal(compat.coverage.available,false);
  assert.match(compat.hints.join(' '),/project build/);
  const behavior=await tools.call('test_run',{workspace,behavior:true});
  assert.match(behavior.error,/Behavior replay/);
  assert.equal(builds.length,2);
  const editor=await tools.call('workspace_editor',{action:'list'});
  assert.equal(editor.policy.buildsEnabled,true);
  const terminal=(command,allow_build=true)=>tools.call('workspace_terminal',{workspace,action:'run',command,allow_build});
  for (const command of ['./gradlew --no-daemon test --tests "demo.PriceTest" --console=plain','.\\gradlew.bat test','gradle test']) {
    const started=await terminal(command);
    assert.ok(started.job);
    const job=jobs.find(started.job);
    await job.promise;
    const read=await tools.call('workspace_terminal',{workspace,action:'read',job:started.job});
    assert.equal(read.outcome,'passed',JSON.stringify(read));
    assert.equal(read.runner.placement,'remote');
    assert.equal(builds.at(-1).job.job,started.job);
    assert.deepEqual(builds.at(-1).selectors,command.includes('--tests')?['demo.PriceTest']:[]);
  }
  await assert.rejects(terminal('gradle test',false),/allow_build/);
  for(const cmd of ['./gradlew test && echo x','gradle test --init-script a','mvn test','./gradlew test --tests -i','gradle test --tests *'])
    await assert.rejects(terminal(cmd),/command|matching/);
  await A.run({...who,tools:['workspace_terminal','workspace_resume']},()=>assert.rejects(terminal('gradle test'),/test_run/));
  const maven=await W.create({name:'maven'});
  W.write(maven.id,'pom.xml',{content:'<project/>'});
  await tools.call('workspace_resume',{workspace:maven.id});
  const mvn=await tools.call('workspace_terminal',{workspace:maven.id,action:'run',command:'./mvnw test',allow_build:true});
  await jobs.find(mvn.job).promise;
  assert.equal(builds.at(-1).tool,'maven');
  assert.equal((await tools.call('test_run',{job:run.job})).outcome,'passed');
  await tools.call('workspace_resume',{workspace});
  cfg.tools={disable:['test_run']};save();
  await assert.rejects(terminal('gradle test'),/test_run/);
  assert.equal(builds.length,6);
}));

test('the paired WebUI credential cannot become the laptop administrator or change build placement',async t=>{
  const C=require('../lib/config');
  const original=fs.readFileSync(path.join(home,'config.json'));
  t.after(()=>{fs.writeFileSync(path.join(home,'config.json'),original);C.reload();});
  const altered=JSON.parse(original);
  altered.server.accessTokens[0].role='admin';
  altered.tests.compileCheck=true;
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(altered));C.reload();
  const auth=A.identity({headers:{authorization:'Bearer '+process.env.DT_UI_TOKEN},socket:{}});
  assert.equal(auth.role,'user');
  A.run(auth,()=>{
    assert.throws(()=>A.checkTool('catalog_sync'),/Administrator/);
    const T=require('../lib/test-targets');
    assert.equal(T.defaultTarget(),'lab-offline');
    assert.throws(()=>T.resolve('local'),/native worker/);
    assert.equal(C.getTests().compileCheck,true);
    assert.equal(require('../lib/test-targets').canCompile(),false);
  });
});
