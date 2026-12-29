const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {connect} = require('./connect.cjs');
const pair=()=> 'DT_WORKER_TOKEN='+'a'.repeat(64)+'\nDT_UI_TOKEN='+'b'.repeat(64)+'\n';
function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dt paired '));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const home=path.join(temp,'original'),dest=path.join(temp,'paired');
  fs.mkdirSync(path.join(home,'envs'),{recursive:true});
  const put=(name,text)=>fs.writeFileSync(path.join(home,name),text);
  const config=envs=>put('config.json',JSON.stringify({envs,tests:{targets:{other:{kind:'local'}}}}));
  return {home,dest,put,config};
}
test('pairing preserves scoped overrides and original files, never enables live routes',t=>{
  const {home,dest,put,config}=fixture(t);
  const def={consul:'${ENDPOINT}',kafkaUi:'${COMMON}'};
  config({dev:def,uat:{...def,envFile:'envs\\uat.env'},qa:{...def,envFiles:['envs/base.env','envs/qa.env']}});
  put('.env','COMMON=http://shared\nENDPOINT=http://default');
  put('envs/.env.dev','ENDPOINT=http://dev');
  put('envs/uat.env','ENDPOINT=http://uat');
  put('envs/base.env','ENDPOINT=http://base\nCOMMON=http://qa-only');
  put('envs/qa.env','ENDPOINT=http://qa');
  const before=fs.readFileSync(path.join(home,'config.json'));
  assert.equal(connect(dest,home,'person@pc',pair),3);
  assert.deepEqual(fs.readFileSync(path.join(home,'config.json')),before);
  assert(!fs.readFileSync(path.join(home,'.env'),'utf8').includes('TOKEN'));
  const cfg=JSON.parse(fs.readFileSync(path.join(dest,'config.json')));
  assert.deepEqual(cfg.server.accessTokens[0].envs,['dev']);
  assert.deepEqual(Object.keys(cfg.tests.targets),['lab-offline','lab-pg']);
  assert(!cfg.execution.routes);
  assert(!JSON.stringify(cfg).includes('b'.repeat(64)));
  assert.match(fs.readFileSync(path.join(dest,'ssh.config'),'utf8'),/LocalForward 127.0.0.1:3000 127.0.0.1:3000/);
  const read=execFileSync(process.execPath,['-e',`
    const c=require('./lib/config');
    process.stdout.write(JSON.stringify(c.envNames().map(n=>[c.getEnv(n).consul,c.getEnv(n).kafkaUi])));
  `],{env:{...process.env,DT_HOME:dest},encoding:'utf8'});
  assert.deepEqual(JSON.parse(read),[['http://dev','http://shared'],['http://uat','http://shared'],['http://qa','http://qa-only']]);
  assert.throws(()=>connect(dest,home,'person@pc',pair),/exists/);
});
test('reject ambiguous sources, unsafe paths and failed pairing before publishing',t=>{
  const {home,dest,put,config}=fixture(t);
  config({dev:{}});
  put('envs/.env.dev','TEST=a');put('envs/dev.env','TEST=b');
  assert.throws(()=>connect(dest,home,'person@pc',pair),/multiple/);
  config({dev:{envFile:'../secret'}});
  assert.throws(()=>connect(dest,home,'person@pc',pair),/relative/);
  config({dev:{envFile:'envs/dev.env'}});
  assert.throws(()=>connect(dest,home,'person@-oSomething',pair),/user@host/);
  assert.throws(()=>connect(dest,home,'person@pc',()=>pair().replaceAll('b','a')),/overlapping/);
  assert(!fs.existsSync(dest));
});
test('model pairing preserves provider secrets and restrictions across repeated setup',t=>{
  const {setup}=require('./model-setup.cjs');
  const {home,dest,put,config}=fixture(t);
  const local='LLM_BASE_URL=https://example.invalid/internal/v1\nLLM_API_KEY=local-only\n';
  config({dev:{}});
  put('envs/dev.env',local);
  connect(dest,home,'person@pc',pair);
  const env=path.join(dest,'.env'),file=path.join(dest,'config.json');
  fs.appendFileSync(env,'EXTRA=unchanged  ');
  const before=fs.readFileSync(env,'utf8'),original=fs.readFileSync(file,'utf8');
  const token=()=> 'c'.repeat(64);
  assert.throws(()=>setup(dest,'absent',token),/Unknown provider/);
  assert.throws(()=>setup(dest,'dev',()=> 'a'.repeat(64)),/overlapping/);
  assert.throws(()=>setup(dest,'dev',()=> 'short'),/Invalid/);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  assert.equal(fs.readFileSync(env,'utf8'),before);
  setup(dest,'dev',token);
  const cfg=JSON.parse(fs.readFileSync(file));
  assert.deepEqual(cfg.llm.pairedProvider,{useLaptopModels:true,environment:'dev'});
  assert.deepEqual(cfg.server.accessTokens.filter(t=>t.id==='lab-model'),[
    {id:'lab-model',role:'user',token:'${DT_MODEL_TOKEN}',modelOnly:true,tools:[],envs:[]}
  ]);
  cfg.llm.pairedProvider.models=['specific-id'];
  fs.writeFileSync(file,JSON.stringify(cfg));
  setup(dest,'dev',token);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),cfg);
  assert.equal(fs.readFileSync(env,'utf8'),before+'\nDT_MODEL_TOKEN='+token()+'\n');
  assert.equal(fs.readdirSync(path.join(dest,'envs')).length,0);
  assert(!fs.readFileSync(env,'utf8').includes('local-only'));
  assert.equal(fs.readFileSync(path.join(home,'envs/dev.env'),'utf8'),local);
});
test('WebUI opt-in follows the registry without elevating role or changing environment and model grants',t=>{
  const {home,dest,put}=fixture(t);
  put('config.json',JSON.stringify({envs:{dev:{},qa:{}},tools:{enable:['all'],disable:['workspace_open']}}));
  connect(dest,home,'person@pc',pair);
  require('./model-setup.cjs').setup(dest,null,()=> 'c'.repeat(64));
  const file=path.join(dest,'config.json');
  const read=()=>JSON.parse(fs.readFileSync(file));
  const starter=read();
  const apply=mode=>execFileSync(process.execPath,['native/connect.cjs','--webui-tools',dest,mode],{stdio:'pipe'});
  const inspect=()=>JSON.parse(execFileSync(process.execPath,['-e',`
    const A=require('./lib/access'),C=require('./lib/config');
    const auth=A.identity({headers:{authorization:'Bearer '+'b'.repeat(64)},socket:{}});
    A.run(auth,async()=>{
      const tools=require('./lib/tools');
      const names=(await tools.schemas()).map(t=>t.name);
      const describe=await tools.call('tool_describe',{name:'pg_query'}).then(t=>t.name,e=>e.code);
      process.stdout.write(JSON.stringify({envs:C.envNames(),role:A.current().role,describe,
        visible:['find','pg_query','workspace_open','catalog_sync'].filter(n=>names.includes(n))}));
    });
  `],{env:{...process.env,DT_HOME:dest,DT_NO_DOCTOR:'1',DT_LOG:'quiet',DT_TOOLS:'all,-workspace_open'},encoding:'utf8'}));
  const restricted={envs:['dev'],role:'user',describe:'DT_ACCESS_DENIED',visible:['find']};
  assert.deepEqual(inspect(),restricted);
  apply('enabled');
  apply('enabled');
  const expected=structuredClone(starter);
  delete expected.server.accessTokens[0].tools;
  assert.deepEqual(read(),expected);
  assert.deepEqual(inspect(),{...restricted,describe:'pg_query',visible:['find','pg_query']});
  apply('starter');
  assert.deepEqual(read(),starter);
  assert.deepEqual(inspect(),restricted);
  const custom=read();
  custom.server.accessTokens[0].tools=['find'];
  fs.writeFileSync(file,JSON.stringify(custom));
  assert.throws(()=>require('./connect.cjs').toolPolicy(dest,'enabled'),/customized/);
  assert.deepEqual(read(),custom);
});
test('private network targets require explicit VPN ranges and preserve existing grants and offline execution',t=>{
  const {home,dest,config}=fixture(t);
  const {laptopNetwork}=require('./connect.cjs');
  config({dev:{},qa:{}});
  connect(dest,home,'person@pc',pair);
  const file=path.join(dest,'config.json');
  const read=()=>JSON.parse(fs.readFileSync(file));
  const before=read();
  for(const ranges of ['0.0.0.0/0','10.1.0.1/16','127.0.0.0/8','169.254.0.0/16','10.4.0.0/16,','192.168.0.0/15'])
    assert.throws(()=>laptopNetwork(dest,'vpn',ranges),/private IPv4/);
  assert.throws(()=>laptopNetwork(dest,'vpn','10.1.0.0/16','qa'),/granted/);
  assert.deepEqual(read(),before);
  for(let i=0;i<2;i++)laptopNetwork(dest,'vpn','10.1.0.0/16, 172.16.0.0/12');
  const after=read();
  assert.deepEqual(after.server,before.server);
  assert.deepEqual(after.tests.targets['lab-offline'],before.tests.targets['lab-offline']);
  assert.deepEqual(after.execution.routes['lab-vpn'].allowedAddresses,['10.1.0.0/16','172.16.0.0/12']);
  assert.equal(after.tests.targets['lab-vpn'].resolveDependencies,true);
  assert.deepEqual(after.tests.targets['lab-vpn'].routes,['lab-vpn']);
  assert.throws(()=>laptopNetwork(dest,'vpn','10.0.0.0/8'),/existing/);
  assert.deepEqual(read(),after);
});

test('existing and new pairings discover only repository inputs from the selected laptop environment',t=>{
  const {home,dest,put,config}=fixture(t);
  const {laptopNetwork,gradleHome}=require('./connect.cjs');
  config({dev:{envFiles:['envs/shared.env','envs/dev.env']},uat:{}});
  put('gradle.properties','nexusUrl=${MIRROR}\nnexusPassword=${PRIVATE_VALUE}\norg.gradle.jvmargs=-Xmx4g\nawsSecret=ignore');
  put('.env','MIRROR=https://example.invalid\nPRIVATE_VALUE=old\n');
  put('envs/shared.env','PRIVATE_VALUE=shared');
  put('envs/dev.env','PRIVATE_VALUE=selected\nNEXUS_USER=reader\nORG_GRADLE_PROJECT_mavenToken=demo');
  put('envs/uat.env','PRIVATE_VALUE=wrong');
  connect(dest,home,'person@pc',pair);
  laptopNetwork(dest,'vpn','10.0.0.0/8','dev');
  const file=path.join(dest,'config.json');
  const read=()=>JSON.parse(fs.readFileSync(file,'utf8'));
  const check=secret=>{
    const code=`
      const get=require('./lib/buildenv').remoteGradle;
      const assert=require('node:assert/strict');
      const data=get('lab-vpn','gradle');
      assert.deepEqual(data.properties,{nexusUrl:'https://example.invalid',nexusPassword:process.argv[1],mavenToken:'demo'});
      assert.equal(data.env.NEXUS_USER,'reader');
      assert.equal(data.env.PRIVATE_VALUE,undefined);
      assert.equal(get('lab-pg','gradle'),undefined);
      assert.equal(get('lab-vpn','node'),undefined);
      assert.equal(get('lab-vpn','maven'),undefined);
    `;
    execFileSync(process.execPath,['-e',code,secret],{cwd:path.join(__dirname,'..'),env:{DT_HOME:dest,HOME:dest,USERPROFILE:dest,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot}});
  };
  check('selected');
  const cfg=read();
  delete cfg.tests.gradleSourceHome;
  delete cfg.tests.gradleEnvFiles;
  fs.writeFileSync(file,JSON.stringify(cfg));
  put('envs/dev.env','PRIVATE_VALUE=rotated\nNEXUS_USER=reader\nORG_GRADLE_PROJECT_mavenToken=demo');
  gradleHome(dest,home);
  assert(!JSON.stringify(read()).includes('rotated'));
  check('rotated');
});

test('WebUI environment grants follow configuration order and Kafka routes each call independently',t=>{
  const {home,dest,config}=fixture(t);
  config({local:{},dev:{},qa:{}});
  connect(dest,home,'person@pc',pair);
  const {toolPolicy,webuiEnvironments}=require('./connect.cjs');
  toolPolicy(dest,'enabled');
  const file=path.join(dest,'config.json');
  const read=()=>JSON.parse(fs.readFileSync(file));
  const before=read();
  assert.throws(()=>webuiEnvironments(dest,'local,unknown'),/Available/);
  assert.deepEqual(read(),before);
  assert.deepEqual(webuiEnvironments(dest,'all'),['local','dev','qa']);
  assert.deepEqual(webuiEnvironments(dest,'dev, local'),['local','dev']);
  before.server.accessTokens[0].envs=['local','dev'];
  assert.deepEqual(read(),before);
  execFileSync(process.execPath,['-e',`
    const assert=require('node:assert/strict');
    const A=require('./lib/access');
    const auth=A.identity({headers:{authorization:'Bearer '+'b'.repeat(64)},socket:{}});
    A.run(auth,async()=>{
      const tools=require('./lib/tools');
      const kafka=(await tools.schemas()).find(t=>t.name==='kafka_last');
      assert.deepEqual(kafka.inputSchema.properties.env.enum,['local','dev']);
      assert.equal(kafka.inputSchema.properties.env.default,'local');
      const calls=[];
      require('./lib/kafka').lastMessages=async(env,topic)=>{calls.push([env,topic]);return []};
      await tools.call('kafka_last',{topic:'example',env:'dev'});
      await tools.call('kafka_last',{topic:'example'});
      await assert.rejects(tools.call('kafka_last',{topic:'example',env:'qa'}));
      assert.deepEqual(calls,[['dev','example'],['local','example']]);
    }).catch(e=>{console.error(e);process.exitCode=1;});
  `],{env:{...process.env,DT_HOME:dest,DT_NO_DOCTOR:'1',DT_LOG:'quiet',DT_TOOLS:'all'}});
});

test('executor routing is opt-in, persists the selected environment and detects Gradle inputs without exposing values',t=>{
  const {home,dest,put,config}=fixture(t);
  const {executorNetwork,webuiEnvironments}=require('./connect.cjs');
  config({local:{},dev:{}});
  put('envs/dev.env','NEXUS_USERNAME=dev-reader\nNEXUS_PASSWORD=from-selected-env');
  fs.mkdirSync(path.join(home,'.gradle'));
  put('.gradle/gradle.properties','nexusUrl=https\\://example.invalid\nsecretKey=ignore');
  connect(dest,home,'person@pc',pair);
  const read=()=>JSON.parse(fs.readFileSync(path.join(dest,'config.json')));
  const before=read();
  assert.throws(()=>executorNetwork(dest,'dev'),/granted/);
  assert.deepEqual(read(),before);
  webuiEnvironments(dest,'all');
  executorNetwork(dest,'dev');
  const current=read();
  executorNetwork(dest);
  assert.deepEqual(read(),current);
  assert.equal(current.tests.webuiTarget,'lab-executor');
  assert.equal(current.execution.routes['lab-executor'].executorRouting,true);
  assert.equal(current.execution.routes['lab-executor'].environment,'dev');
  assert.deepEqual(current.tests.targets['lab-offline'],before.tests.targets['lab-offline']);
  assert.deepEqual(current.tests.targets['lab-pg'],before.tests.targets['lab-pg']);
  const script=`
    const details={},assert=require('node:assert/strict');
    const data=require('./lib/buildenv').remoteGradle('lab-executor','gradle',details);
    assert.deepEqual(details,{environment:'dev',files:['source/.gradle'],sourceHomeLinked:true});
    assert.equal(data.properties.nexusUrl,'https://example.invalid');
    assert.equal(data.properties.nexusUser,'dev-reader');
    assert.equal(data.properties.nexusPassword,'from-selected-env');
    assert.equal(data.env.NEXUS_USER,'dev-reader');
    assert.equal(data.env.NEXUS_URL,'https://example.invalid');
    assert(!JSON.stringify(data).includes('ignore'));
  `;
  execFileSync(process.execPath,['-e',script],{cwd:path.join(__dirname,'..'),env:{DT_HOME:dest,HOME:dest,USERPROFILE:dest,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot}});
});

test('PC semantic setup preserves direct configuration and grants for other clients',t=>{
  const {home,dest,config}=fixture(t);
  config({dev:{}});
  connect(dest,home,'person@pc',pair);
  const file=path.join(dest,'config.json');
  const cfg=JSON.parse(fs.readFileSync(file));
  cfg.semantic={url:'http://semantic:4110',token:'${DIRECT_TOKEN}'};
  fs.writeFileSync(file,JSON.stringify(cfg));
  for(let i=0;i<2;i++) require('./connect.cjs').pcSemantic(dest);
  cfg.execution.workers.lab.semantic=true;
  const token=cfg.server.accessTokens[0];
  token.tools.push('semantic_capabilities','semantic_index','semantic_search','semantic_query','semantic_trace','tla_path');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),cfg);
  assert(!token.tools.includes('workspace_write'));
  require('./connect.cjs').toolPolicy(dest,'starter');
  assert(!JSON.parse(fs.readFileSync(file)).server.accessTokens[0].tools.includes('semantic_index'));
  token.tools=['find'];
  fs.writeFileSync(file,JSON.stringify(cfg));
  require('./connect.cjs').pcSemantic(dest);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),cfg);
});

test('linked settings follow config and credential rotation while preserving private grants',t=>{
  const {home,dest,put,config}=fixture(t);
  config({dev:{consul:'${HOST}'}});
  put('envs/dev.env','HOST=http://old');
  put('.env','LLM_BASE_URL=https://old.invalid\n');
  connect(dest,home,'person@pc',pair);
  const inspect=()=>JSON.parse(execFileSync(process.execPath,['-e',`
    const c=require('./lib/config'),s=c.load();
    console.log(JSON.stringify([c.getEnv('dev').consul,c.getTools().disable,s.secrets.LLM_BASE_URL,
      c.getServer().accessTokens.find(t=>t.id==='lab-ui').envs,s.raw.tests.compileCheck]));
  `],{env:{...process.env,DT_HOME:dest,DT_TOOLS:undefined},encoding:'utf8'}));
  assert.deepEqual(inspect(),['http://old',[],'https://old.invalid',['dev'],false]);
  put('.env','LLM_BASE_URL=https://new.invalid\nDT_TOOLS=all,-workspace_write\n');
  put('envs/another.env','NEXT=http://new');
  config({dev:{consul:'${NEXT}',envFiles:['envs/dev.env','envs/another.env']},prod:{}});
  assert.deepEqual(inspect(),['http://new',['workspace_write'],'https://new.invalid',['dev'],false]);
  assert.equal(fs.readFileSync(path.join(dest,'.env'),'utf8'),pair());
});

test('existing shared admin entry can reconnect and configure the PC without rewriting roles or credentials',t=>{
  const {home,dest,config}=fixture(t);
  config({dev:{},qa:{}});
  connect(dest,home,'person@pc',pair);
  const file=path.join(dest,'config.json');
  const read=()=>JSON.parse(fs.readFileSync(file));
  const cfg=read();
  cfg.server.accessTokens[0].role='admin';
  fs.writeFileSync(file,JSON.stringify(cfg));
  const api=require('./connect.cjs');
  api.webuiEnvironments(dest,'all');
  api.pcSemantic(dest);
  api.toolPolicy(dest,'enabled');
  api.executorNetwork(dest,'qa');
  const updated=read();
  assert.equal(updated.server.accessTokens[0].role,'admin');
  assert.equal(updated.tests.webuiTarget,'lab-executor');
  assert.equal(fs.readFileSync(path.join(dest,'.env'),'utf8'),pair());
  const summary=()=>require('node:child_process').spawnSync(process.execPath,['native/connect.cjs','--summary',dest],{encoding:'utf8'});
  const valid=summary();
  assert.equal(valid.status,0);
  assert.match(valid.stderr,/runs as user/);
  assert.match(valid.stderr,/lab-executor/);
  assert.ok(!valid.stderr.includes('b'.repeat(64)));
  const duplicate=structuredClone(updated);
  duplicate.server.accessTokens.push({...duplicate.server.accessTokens[0]});
  fs.writeFileSync(file,JSON.stringify(duplicate));
  assert.match(summary().stderr,/Duplicate lab-ui/);
  assert.throws(()=>api.executorNetwork(dest,'dev'),/Duplicate lab-ui/);
  for(const [changes,expected] of [
    [{role:'owner'},/Invalid role/],[{revoked:true},/revoked/],[{modelOnly:true},/modelOnly/],
    [{token:'do-not-print-fixture'},/DT_UI_TOKEN/],[{principal:'unrelated'},/overrides its principal/],
    [{id:'different'},/No lab-ui entry/]
  ]){
    const altered=structuredClone(updated);
    Object.assign(altered.server.accessTokens[0],changes);
    fs.writeFileSync(file,JSON.stringify(altered));
    const failed=summary();
    assert.notEqual(failed.status,0);
    assert.match(failed.stderr,expected);
    assert.doesNotMatch(failed.stderr,/do-not-print-fixture/);
    assert.throws(()=>api.pcSemantic(dest),expected);
    assert.deepEqual(read(),altered);
  }
});
