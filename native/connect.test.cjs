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
  assert.deepEqual(Object.keys(cfg.tests.targets),['other','lab-offline','lab-pg']);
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
  assert.equal(fs.readFileSync(path.join(dest,cfg.envs.dev.envFile),'utf8').trim(),local.trim());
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
