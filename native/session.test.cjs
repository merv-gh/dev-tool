'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const old=require('./connect.cjs');
const {resolve,prepare}=require('./session.cjs');
const pc='fixture@pc';
const pair=(a='a',b='b')=>'DT_WORKER_TOKEN='+a.repeat(64)+'\nDT_UI_TOKEN='+b.repeat(64)+'\n';
const rotated=()=> 'DT_MODEL_TOKEN='+'f'.repeat(64)+'\r\n'+pair('d','e');
function fixture(t) {
  const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dt session ')));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const home=path.join(temp,'original home'),legacy=path.join(temp,'paired');
  fs.mkdirSync(path.join(home,'envs'),{recursive:true});
  const put=(name,text)=>fs.writeFileSync(path.join(home,name),text);
  const config={envs:{dev:{},qa:{envFiles:['envs/base.env','envs/qa.env'],kafkaUi:'${KAFKA}'}}};
  put('config.json',JSON.stringify(config));
  put('envs/.env.dev','NEXUS_USER=private-user\n');
  put('envs/base.env','KAFKA=http://base\n');
  put('envs/qa.env','KAFKA=http://qa\n');
  put('gradle.properties','nexusUser=${NEXUS_USER}\n');
  const paths={legacy,file:path.join(temp,'connection.json')};
  const link=()=>old.connect(legacy,home,pc,()=>pair());
  const edit=fn=>{
    const f=path.join(legacy,'config.json'),cfg=JSON.parse(fs.readFileSync(f));
    fn(cfg.server.accessTokens[0],cfg);
    fs.writeFileSync(f,JSON.stringify(cfg));
  };
  return {temp,paths,legacy,home,config,put,link,edit};
}
function application({temp,home},session,extra='') {
  const file=path.join(temp,'check.cjs');
  fs.writeFileSync(file,`
    const assert=require('node:assert/strict');
    const C=require(process.cwd()+'/lib/config'), A=require(process.cwd()+'/lib/access');
    const auth=key=>A.identity({headers:{authorization:'Bearer '+key.repeat(64)},socket:{}});
    assert.equal(process[Symbol.for('dt.native.session')],undefined);
    assert.equal(C.CONFIG_DIR,process.env.DT_HOME);
    assert.equal(C.PATHS.plugins,require('node:path').join(C.CONFIG_DIR,'plugins'));
    assert.equal(C.load().lookup()('DT_UI_TOKEN'),undefined);
    assert.doesNotMatch(JSON.stringify(C.serializeSnapshot()),/d{64}|e{64}|f{64}/);
    assert.equal(auth('b'),null);
    assert.equal(auth('f'),null);
    const ui=auth('e');
    assert.equal(ui.role,'user');
    assert.deepEqual(ui.envs,['dev','qa']);
    assert.equal(C.getServer().accessTokens.find(t=>t.id==='lab-model').modelOnly,true);
    A.run(ui,()=>{
      assert.equal(require(process.cwd()+'/lib/test-targets').defaultTarget(),'lab-executor');
      assert.equal(require(process.cwd()+'/lib/buildenv').remoteGradle('lab-executor','gradle').properties.nexusUser,'private-user');
    });
    ${extra}
    console.log(JSON.stringify([C.HOME,C.getEnv('qa').kafkaUi]));
  `);
  const env={...process.env,DT_HOME:home,DT_NATIVE_URL:'http://127.0.0.1:12345'};
  delete env.DT_UI_TOKEN;
  const {config,data,uiToken:ui,modelToken:model}=session;
  return JSON.parse(execFileSync(process.execPath,[path.join(__dirname,'session.cjs'),'--serve',file],{
    env,cwd:path.dirname(__dirname),input:JSON.stringify({config,data,ui,model}),encoding:'utf8'}));
}
test('original home only, SSH credentials stay in memory and settings are read in place',t=>{
  const f=fixture(t),{home,paths,legacy,config}=f;
  assert.equal(resolve({source:home},paths).local,true);
  const start=resolve({source:home,pc,network:true},paths);
  assert.equal(start.state.builder,'pc');
  const result=prepare(start,rotated);
  assert.deepEqual(application(f,result),[home,'http://qa']);
  assert.equal(fs.existsSync(legacy),false);
  assert.equal(fs.readFileSync(path.join(home,'config.json'),'utf8'),JSON.stringify(config));
  assert.deepEqual(fs.readdirSync(home).sort(),['config.json','envs','gradle.properties']);
  assert.doesNotMatch(fs.readFileSync(paths.file,'utf8'),/private-user|[a-f0-9]{64}|lab-ui|TOKEN|KAFKA/);
  if(process.platform!=='win32')assert.equal(fs.statSync(paths.file).mode&0o777,0o600);
  f.put('envs/qa.env','KAFKA=http://changed');
  assert.deepEqual(application(f,prepare(resolve({},paths),rotated)),[home,'http://changed']);
  assert.throws(()=>resolve({pc:'another@pc'},paths),/another home or PC/);
});
test('existing service identities, aliases and old keys cannot block startup or shadow the SSH credentials',t=>{
  const f=fixture(t),{home,paths,config,put}=f;
  config.server={accessTokens:[
    {id:'lab-ui',role:'admin',token:'b'.repeat(64)},
    {id:'lab-model',role:'admin',token:'${DT_MODEL_TOKEN}'},
    {id:'obsolete',principal:'lab-ui',role:'admin',token:'a'.repeat(64)},
    {id:'alias',principal:'${OLD_ID}',token:'c'.repeat(64)},
    {id:'placeholder',token:'${DT_UI_TOKEN}'},
    {id:'operator',role:'admin',token:'${OPERATOR_KEY}'}
  ]};
  config.execution={workers:{obsolete:{transport:'trusted-local'}}};
  config.tests={targets:{stale:{worker:'obsolete'},localOnly:{kind:'local',reviewed:true}}};
  const files={
    'config.json':JSON.stringify(config),
    '.env':'DT_UI_TOKEN='+'b'.repeat(64)+'\nOLD_ID=lab-model\nOPERATOR_KEY='+'g'.repeat(64),
    '.env.personal':'DT_WORKER_TOKEN='+'a'.repeat(64),
    'envs/base.env':'DT_MODEL_TOKEN='+'c'.repeat(64)
  };
  for(const [name,value] of Object.entries(files))put(name,value);
  const verify=`
    for(let i=0;i<2;i++){
      assert.deepEqual(C.getServer().accessTokens.map(t=>t.id),['operator','lab-ui','lab-model']);
      assert.equal(auth('g').role,'admin');
      for(const key of ['a','b','c'])assert.equal(auth(key),null);
      assert.equal(auth('e').role,'user');
      assert.doesNotMatch(JSON.stringify(C.serializeSnapshot()),/a{64}|b{64}|c{64}|DT_(?:UI|MODEL|WORKER)_TOKEN/);
      assert.equal(C.load().raw.tests.targets.stale,undefined);
      assert.equal(C.load().raw.tests.targets.localOnly.kind,'local');
      assert.deepEqual(Object.keys(C.load().raw.execution.workers),['lab']);
      C.reload();
    }
    new (require('node:worker_threads').Worker)(\`
      const assert=require('node:assert/strict');
      const config=require(process.cwd()+'/lib/config');
      assert.deepEqual(config.getServer().accessTokens.map(t=>t.id),['operator']);
      assert.equal(config.load().raw.tests.webuiTarget,'lab-executor');
      assert.doesNotMatch(JSON.stringify(config.serializeSnapshot()),/[a-f]{64}/);
    \`,{eval:true});
  `;
  for(const args of [{source:home,pc,network:true},{}])
    assert.deepEqual(application(f,prepare(resolve(args,paths),rotated),verify),[home,'http://qa']);
  for(const [name,value] of Object.entries(files))assert.equal(fs.readFileSync(path.join(home,name),'utf8'),value);
  assert.doesNotMatch(fs.readFileSync(paths.file,'utf8'),/TOKEN|[a-g]{64}|obsolete/);
});
test('operator sync runs without WebUI credentials and keeps unrelated token validation',t=>{
  const {home,config,put}=fixture(t);
  const env={...process.env,DT_HOME:home,DT_CACHE_DIR:path.join(home,'cache'),DT_LOG:'quiet'};
  delete env.DT_UI_TOKEN;
  const sync=()=>execFileSync(process.execPath,['dist/dt.js','sync','index'],{
    cwd:path.dirname(__dirname),env,encoding:'utf8',stdio:'pipe',timeout:30000});
  config.server={accessTokens:[{id:'lab-ui',token:'${DT_UI_TOKEN}'}]};
  put('config.json',JSON.stringify(config));
  assert.doesNotThrow(sync);
  config.server.accessTokens.push({id:'another',token:'short'});
  put('config.json',JSON.stringify(config));
  assert.throws(sync,/Each access token/);
});
test('upgrade keeps existing workspaces and routing without depending on old credentials or configuration',t=>{
  const f=fixture(t),{legacy,paths}=f;
  f.link();
  old.webuiEnvironments(legacy,'all');
  old.toolPolicy(legacy,'enabled');
  old.executorNetwork(legacy,'dev');
  old.pcSemantic(legacy);
  require('./model-setup.cjs').setup(legacy,null,()=>'c'.repeat(64));
  f.edit(ui=>ui.role='admin');
  const ssh=fs.readFileSync(path.join(legacy,'ssh.config'));
  fs.writeFileSync(path.join(legacy,'pc-builder'),createHash('sha256').update(ssh).digest('hex').toUpperCase()+'\n');
  fs.mkdirSync(path.join(legacy,'work'));
  fs.writeFileSync(path.join(legacy,'work','prior'),'owned');
  fs.renameSync(path.join(legacy,'.env'),path.join(legacy,'.env.unused'));
  const plan=resolve({},paths);
  assert.equal(plan.state.builder,'pc');
  assert.equal(plan.state.semantic,true);
  assert.deepEqual(application(f,prepare(plan,rotated)),[legacy,'http://qa']);
  for(const name of ['ssh.config','source-home','config.json'])fs.renameSync(path.join(legacy,name),path.join(legacy,name+'.unused'));
  assert.deepEqual(application(f,prepare(resolve({},paths),rotated)),[legacy,'http://qa']);
  assert.equal(fs.readFileSync(path.join(legacy,'work','prior'),'utf8'),'owned');
});
test('a disabled example and custom worker cannot block a normal restart or explicit connection',t=>{
  const {link,edit,paths,home,legacy}=fixture(t);
  link();
  old.executorNetwork(legacy,'dev');
  edit((_,c)=>{
    c.tests.targets['lab-orders']=require('./config.example.json').tests.targets['lab-orders'];
    c.tests.targets.external={worker:'other',reviewed:true,principals:['other'],env:{KEY:'do-not-copy'}};
    c.tests.targets['lab-executor'].principals.push('other');
    c.tests.targets['lab-pg'].postgresModes=['fresh'];
    c.tests.targets['lab-offline'].gradleBuildCache=false;
  });
  const original=fs.readFileSync(path.join(legacy,'config.json'),'utf8');
  for(const options of [{},{source:home,pc,network:true}]){
    const plan=resolve(options,paths);
    const {targets,webuiTarget}=plan.config.tests;
    assert.equal(webuiTarget,'lab-executor');
    assert.deepEqual(targets['lab-executor'].principals,['lab-ui']);
    assert.deepEqual(targets['lab-pg'].postgresModes,['fresh']);
    assert.equal(targets['lab-offline'].gradleBuildCache,false);
    assert.equal(targets.external,undefined);
    assert.equal(targets['lab-orders'],undefined);
    assert.doesNotMatch(JSON.stringify(plan),/do-not-copy/);
  }
  prepare(resolve({},paths),rotated);
  assert.equal(fs.readFileSync(path.join(legacy,'config.json'),'utf8'),original);
  assert.equal(resolve({},paths).config.tests.webuiTarget,'lab-executor');
});
test('only the unchanged VPN grant survives when another network target is restricted',t=>{
  const {link,edit,paths,legacy}=fixture(t);
  link();
  old.executorNetwork(legacy,'dev');
  old.laptopNetwork(legacy,'fixture VPN','10.1.0.0/16','dev');
  edit((_,c)=>c.tests.targets['lab-executor'].principals=['other']);
  const {config}=prepare(resolve({},paths),rotated);
  assert.equal(config.tests.webuiTarget,'lab-vpn');
  assert.deepEqual(Object.keys(config.execution.routes),['lab-vpn']);
  assert.deepEqual(config.execution.routes['lab-vpn'].allowedAddresses,['10.1.0.0/16']);
  assert.deepEqual(resolve({},paths).config.execution.routes,config.execution.routes);
});
test('missing targets and a changed live grant stay unavailable without blocking SSH',t=>{
  const {link,edit,paths,home,legacy}=fixture(t);
  link();
  old.executorNetwork(legacy,'dev');
  edit((_,c)=>{
    delete c.tests.targets['lab-pg'];
    c.tests.targets['lab-offline'].principals=['other'];
    c.execution.routes['lab-executor'].ttlSeconds=5;
  });
  const first=prepare(resolve({},paths),rotated);
  assert.deepEqual(first.config.tests.targets,{});
  assert.equal(first.config.execution.routes,undefined);
  assert.deepEqual(resolve({},paths).config.tests.targets,{});
  const next=prepare(resolve({source:home,pc,network:true},paths),rotated);
  assert.deepEqual(Object.keys(next.config.tests.targets),['lab-executor']);
  assert.equal(resolve({},paths).config.tests.webuiTarget,'lab-executor');
});
test('migration preserves restricted grants and rejects revoked identities',t=>{
  const {link,edit,paths}=fixture(t);
  link();
  edit(ui=>{ui.tools=['find'];ui.story='limited';});
  const plan=resolve({},paths);
  assert.deepEqual(plan.state.tools,['find']);
  assert.deepEqual(plan.state.envs,['dev']);
  assert.equal(plan.state.story,'limited');
  assert.throws(()=>resolve({tools:'enabled'},paths),/customized/);
  edit((ui,c)=>c.tests.targets['lab-offline'].reviewed=false);
  assert.equal(resolve({},paths).config.tests.targets['lab-offline'],undefined);
  edit(ui=>ui.revoked=true);
  assert.throws(()=>resolve({},paths),/revoked/);
});
test('no account needs to be restored to connect explicitly from an incomplete installation',t=>{
  const {link,edit,paths,home}=fixture(t);
  link();
  edit((_,c)=>c.server.accessTokens=[]);
  assert.throws(()=>resolve({},paths),/Incomplete/);
  assert.equal(prepare(resolve({source:home,pc},paths),()=>pair()).data,home);
});
test('failed SSH and malformed credentials never save a new connection',t=>{
  const {paths,home}=fixture(t);
  const start=resolve({source:home,pc},paths);
  for(const bad of [()=>{throw Error('no SSH')},()=>pair('a','a'),()=>pair()+pair(),()=>'',()=>pair()+'banner'])
    assert.throws(()=>prepare(start,bad),/SSH|credentials/);
  assert.equal(fs.existsSync(paths.file),false);
});
test('standalone sync and local server resolve the same conventional and ordered environment files',t=>{
  const {home,config,put}=fixture(t);
  config.envs.dev.kafkaUi='${KAFKA}';
  put('config.json',JSON.stringify(config));
  put('envs/.env.dev','KAFKA=http://dev');
  const check=`
    const C=require('./lib/config');
    console.log(JSON.stringify(C.envNames().map(name=>C.getEnv(name).kafkaUi)));
  `;
  const values=execFileSync(process.execPath,['-e',check],{
    env:{...process.env,DT_HOME:home},cwd:path.dirname(__dirname),encoding:'utf8'});
  assert.deepEqual(JSON.parse(values),['http://dev','http://qa']);
});
