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
