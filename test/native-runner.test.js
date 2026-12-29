const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-native-targets-'));
process.env.DT_HOME = home;
process.env.DT_UI_TOKEN = 'fixture-ui-credential-123456789';
delete process.env.DT_NATIVE_URL;
delete process.env.DT_NATIVE_TOKEN;
const config = require('../native/config.example.json');
config.tests.targets.strictPg = {...config.tests.targets['lab-pg'],postgresModes:['fresh']};
config.tests.targets.invalidPg = {...config.tests.targets['lab-pg'],postgresModes:['raw']};
const live = config.tests.targets['lab-orders'];
live.reviewed = live.allowLive = true;
live.deployment.revision = 'abc';
config.tests.targets.wrong = {...live,environment:'uat'};
config.tests.targets.mixed = {...live,runnerUrl:'https://example.invalid'};
config.tests.targets.script = {...live,env:{JAVA_TOOL_OPTIONS:'forbidden'}};
config.tests.targets.unscoped = {...live,principals:[]};
config.tests.targets.offline = {...live,kind:'local'};
config.tests.targets.unrelated = {...live,dependencies:[{...live.dependencies[0],id:'other'}]};
config.tests.targets.cachedLive = {...live,gradleBuildCache:true};
config.tests.targets.badCache = {...config.tests.targets['lab-offline'],gradleBuildCache:'true'};
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(config));
const access = require('../lib/access');
const T = require('../lib/test-targets');
const as = (principalId,fn,envs=['dev'])=>access.run({multiUser:true,principalId,storyId:'native',role:'user',envs},fn);
test.after(()=>fs.rmSync(home,{recursive:true,force:true}));

test('native targets never silently use the legacy runner or local computer',()=>{
  as('lab-ui',()=>{
    assert.throws(()=>T.resolve('lab-offline'),/coordinator unavailable/);
    const target=T.resolve('lab-orders',{inspection:true});
    assert.equal(target.metadata.host.worker,'lab');
    assert.equal(target.forceLocal,false);
    assert.equal(target.requireRunner,true);
    assert.throws(()=>T.resolve('lab-orders',{db:{},inspection:true}),/laptop database/);
    assert.throws(()=>T.resolve('mixed',{inspection:true}),/legacy runner/);
    assert.throws(()=>T.resolve('script',{inspection:true}),/URL bindings/);
    assert.throws(()=>T.resolve('offline',{inspection:true}),/live-dev/);
    assert.throws(()=>T.resolve('unrelated',{inspection:true}),/dependency/);
    assert.throws(()=>T.resolve('cachedLive',{inspection:true}),/Gradle build cache/);
    assert.throws(()=>T.resolve('badCache',{inspection:true}),/Gradle build cache/);
    assert.throws(()=>T.resolve('wrong',{inspection:true}),/Environment/);
    assert.throws(()=>T.resolve('unscoped',{inspection:true}),/principal/);
    assert.equal(T.resolve('local').forceLocal,true);
    process.env.DT_NATIVE_URL='http://127.0.0.1:12345';
    try{assert.throws(()=>T.resolve('local'),/native worker/)}
    finally{delete process.env.DT_NATIVE_URL}
  });
  as('other',()=>assert.throws(()=>T.resolve('lab-orders',{inspection:true}),/principal/));
});

test('PostgreSQL choices are explicit, bounded and restricted to reviewed container targets',()=>{
  const postgres={mode:'persistent',name:'reference',revision:'new',prepare_only:true,seed_path:'fixtures/data.sql'};
  const select=(choice,target='lab-pg')=>T.resolve(target,{inspection:true,postgres:choice}).metadata;
  as('lab-ui',()=>{
    assert.equal(select(postgres).postgres.default,'fresh');
    assert.deepEqual(select({mode:'fresh'},'strictPg').postgres.modes,['fresh']);
    assert.throws(()=>select(postgres,'strictPg'),/allowed postgres mode/);
    assert.throws(()=>select(undefined,'invalidPg'),/postgresModes/);
    for(const id of ['local','lab-offline','lab-orders']) assert.throws(()=>select(postgres,id),/Docker PostgreSQL/);
    for(const bad of [{seed_path:'../escape.sql'},{seed_path:'C:\\private.sql'},{name:'../db'},
      {revision:'stale'},{mode:'fresh'},{mode:'template'},{ttl_ms:1000},{command:'docker'}])
      assert.throws(()=>select({...postgres,...bad}));
    assert.throws(()=>T.resolve('lab-pg',{inspection:true,postgres,fixtureRuntime:'fixture'}),/laptop database/);
    assert.notEqual(T.jobKey({workspace:'example',postgres}),T.jobKey({workspace:'example',postgres:{mode:'fresh'}}));
  });
  as('other',()=>assert.throws(()=>select(postgres),/principal/));
});
