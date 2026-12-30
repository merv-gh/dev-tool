const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {windowsBatch,dockerApi}=require('../lib/terminal-build');

test('choose a compatible docker-java API only for a newer engine and preserve user settings',()=>{
  const env={};
  dockerApi(env,()=>'1.40 1.54');
  assert.equal(env.JAVA_TOOL_OPTIONS,'-Dapi.version=1.44');
  dockerApi(env,()=>assert.fail('explicit option must win'));
  const explicit={DOCKER_API_VERSION:'1.45'};
  dockerApi(explicit,()=>assert.fail('no probe'));
  assert.equal(explicit.JAVA_TOOL_OPTIONS,'-Dapi.version=1.45');
  for(const s of ['1.24 1.41','not available','']){
    const empty={};
    dockerApi(empty,()=>s);
    assert.deepEqual(empty,{});
  }
  assert.equal(windowsBatch('gradlew.bat',['test','--tests','some.Test*']).at(-1),'""gradlew.bat" "test" "--tests" "some.Test*""');
  assert.throws(()=>windowsBatch('mvn.cmd',['%PATH%']),/Unsupported/);
});
test('terminal build reads one original home, streams masked logs and preserves the wrapper exit code',{skip:process.platform==='win32'},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dt tests '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const home=path.join(root,'home'),project=path.join(root,'my project');
  fs.mkdirSync(path.join(home,'envs'),{recursive:true});fs.mkdirSync(project);
  const put=(f,s)=>fs.writeFileSync(path.join(home,f),s);
  put('config.json',JSON.stringify({envs:{dev:{},qa:{envFiles:['envs/common.env','envs/qa.env']}},
    server:{accessTokens:[{id:'lab-ui',token:'${DT_UI_TOKEN}'}]},
    tests:{env:{ALLOWED:'${BUILD_VAR}'},passEnv:['CUSTOM','DT_WORKER_TOKEN'],args:['--configured'],runnerUrl:'http://127.0.0.1:1'}}));
  put('.env','SECRET_OTHER=unused\nDT_WORKER_TOKEN=nope\n');
  put('envs/common.env','BUILD_VAR=common\nNEXUS_USER=tester\n');
  put('envs/qa.env','BUILD_VAR=selected\nPASSWORD=qa-secret\nCUSTOM=custom\nDOCKER_API_VERSION=1.44\nTESTCONTAINERS_HOST_OVERRIDE=sample\n');
  put('envs/dev.env','PASSWORD=dev-secret\n');
  put('gradle.properties','nexusPassword=${PASSWORD}\n');
  fs.writeFileSync(path.join(project,'gradlew'),`set -eu
test "$ORG_GRADLE_PROJECT_nexusPassword" = "qa-secret"
test "$NEXUS_USERNAME" = tester
test "$CUSTOM" = custom
test "$ALLOWED" = selected
test "$TESTCONTAINERS_HOST_OVERRIDE" = sample
test -z "\${SECRET_OTHER:-}\${DT_WORKER_TOKEN:-}\${PASSWORD:-}"
test "$*" = "check --tests a.Test --configured"
echo "wrapper $NEXUS_PASSWORD"
exit 7`);
  const run=()=>spawnSync(process.execPath,['cli.js','test-local',project,'--env','qa','--','check','--tests','a.Test'],
    {encoding:'utf8',env:{PATH:process.env.PATH,HOME:root,DT_HOME:home}});
  const r=run();
  assert.equal(r.status,7,r.stderr);
  assert.deepEqual(JSON.parse(r.stdout),{tool:'gradle',environment:'qa',placement:'terminal',code:7,timedOut:false});
  assert.match(r.stderr,/wrapper \*\*\*/);assert(!r.stderr.includes('qa-secret'));
  fs.unlinkSync(path.join(home,'envs/qa.env'));
  assert.notEqual(run().status,7);
});
