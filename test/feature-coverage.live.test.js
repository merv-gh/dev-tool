const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const env=process.env;
const enabled=env.DT_SEMANTIC_LIVE_URL && env.DT_SEMANTIC_LIVE_TOKEN && env.DT_TEST_MAVEN;
test('Git + Joern + test_run on a two-branch feature reject a partial run and accept both cases',{skip:!enabled,timeout:600000},async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-feature-'));
  const root=path.join(home,'project');
  Object.assign(env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1',DT_STATE_BACKEND:'legacy'});
  for(const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_WORK_DIR','DT_PASSPORTS_DIR','DT_SEMANTIC_TOKEN','DT_SEMANTIC_URL','DT_RUNNER_URL','DT_TOOLS']) delete env[key];
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},scripts:{starters:false},
    tests:{maven:env.DT_TEST_MAVEN,mavenRepo:env.DT_MAVEN_REPO||path.join(os.homedir(),'.m2/repository'),offline:true},
    semantic:{url:env.DT_SEMANTIC_LIVE_URL,token:env.DT_SEMANTIC_LIVE_TOKEN}}));
  const T=require('../lib/tools'),W=require('../lib/workspace');
  t.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();fs.rmSync(home,{force:true,recursive:true});});
  function write(name,text){
    fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});
    fs.writeFileSync(path.join(root,name),text);
  }
  write('pom.xml',fs.readFileSync(path.join(__dirname,'fixtures/lombok-service/pom.xml'),'utf8'));
  const file='src/main/java/demo/Price.java';
  const content=`package demo;
public class Price {
  public static int quote(int units) {
    if (units <= 0)
      return 0;
    return units + 1;
  }
}
`;
  write(file,content.replace('<= 0','< 0').replace('return 0','return -1').replace('units + 1','units'));
  write('src/test/java/demo/PriceTest.java',`package demo;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
class PriceTest {
  @Test void positive() { assertEquals(6, Price.quote(5)); }
  @Test void zero() { assertEquals(0, Price.quote(0)); }
}`);
  const git=(...args)=>execFileSync('git',['-c','user.name=Tester','-c','user.email=test@example.test',...args],{cwd:root,stdio:'pipe'});
  git('init','-q','-b','main');git('add','.');git('commit','-qm','base');
  const {id:workspace}=await W.open({project:'DEMO',repo:'feature',url:'file://'+root,ref:'main'});
  W.write(workspace,file,{content});
  W.reindex(workspace);
  async function settle(tool,args){
    let r=await T.call(tool,args);
    for(let i=0;i<20&&['running','queued'].includes(r.state);i++)
      r=await T.call(tool,{...(r.next?.arguments||{job:r.job}),...(tool==='test_run'?{}:{waitMs:30000})});
    assert.ok(!r.error,r.error);return r;
  }
  const built=await settle('semantic_index',{repo:'work/'+workspace,language:'java',waitMs:30000});
  const tlc=!!env.DT_TLC_JAR;
  async function check(name,selector,query){
    const run=await settle('test_run',{workspace,coverage:true,mode:'build',tests:[selector]});
    assert.equal(run.outcome,'passed',JSON.stringify(run).slice(0,1500));
    assert.ok(run.coverage.id,JSON.stringify(run.coverage));
    const r=await settle('tla_path',{...query,workspace,report:run.coverage.id,tlc,waitMs:30000});
    assert.ok(r.coverage,JSON.stringify(r).slice(0,900));
    if(env.DT_FEATURE_DEMO){
      const data=require('../lib/results').load(new URL(r.view).pathname.split('/').pop()).data;
      fs.mkdirSync(env.DT_FEATURE_DEMO,{recursive:true});
      const html=require('../lib/views').render('tla-path',data,{title:data.title},{metaCsp:true});
      fs.writeFileSync(path.join(env.DT_FEATURE_DEMO,name+'.html'),html);
    }
    return r;
  }
  const partial=await check('partial','PriceTest#positive',{revisionSet:built.revisionSet,entry:'quote'});
  assert.equal(partial.coverage.status,'violated',JSON.stringify(partial.coverage));
  assert.deepEqual(partial.coverage.branches,[1,2]);
  if(tlc)assert.equal(partial.coverage.tlc,'violated');
  const full=await check('covered','PriceTest',{job:partial.job,path:2});
  assert.equal(full.coverage.status,'satisfied',JSON.stringify(full.coverage));
  assert.deepEqual(full.coverage.branches,[2,2]);
  assert.equal(full.coverage.satisfied,3);
  assert.equal(full.coverage.required,partial.coverage.required);
  if(tlc)assert.equal(full.coverage.tlc,'checked');
  W.write(workspace,file,{content:content.replace('+ 1','+ 2')});
  const stale=await settle('tla_path',{job:partial.job,workspace,report:full.coverage.report});
  assert.equal(stale.coverage.status,'inconclusive');
  assert.equal(stale.coverage.ok,false);
});
