const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('clean Gradle app probes absolute REST calls on loopback with no project tests',{
  skip:!process.env.DT_TEST_GRADLE,timeout:300000
},async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-http-probe-'));
  const gradle=process.env.DT_TEST_GRADLE;
  for(const key of Object.keys(process.env))if(key.startsWith('DT_'))delete process.env[key];
  Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},tests:{gradle}}));
  const W=require('../lib/workspace'),G=require('../lib/git');
  try{
    const {id}=await W.create({name:'notify'}),dir=W.checkId(id).path;
    fs.writeFileSync(path.join(dir,'build.gradle'),`plugins { id 'java' }
repositories { mavenLocal(); mavenCentral() }
dependencies { implementation 'org.springframework:spring-web:6.1.14' }
`);
    const src=path.join(dir,'src/main/java/example');
    fs.mkdirSync(src,{recursive:true});
    fs.writeFileSync(path.join(src,'Notify.java'),`package example;
import org.springframework.web.client.RestTemplate;
public class Notify {
    private final RestTemplate client;
    public Notify(RestTemplate client){this.client=client;}
    public String send(String name){
        if(name.isBlank()) return "ignored";
        client.postForObject("https://ledger.invalid/events",name,String.class);
        return "ok";
    }
}`);
    await G.git(['add','.'],dir);
    await G.git(['commit','-qm','Initial sources'],dir,['-c','user.name=dt','-c','user.email=dt@example.org']);
    W.reindex(id);
    const run=await require('../lib/testrun').run(id,{mode:'build',behavior:{}});
    assert.equal(run.outcome,'passed',JSON.stringify(run.behavior));
    assert.deepEqual(run.behavior.asserted,['http POST ledger.invalid/events']);
    assert.equal(await G.git(['status','--porcelain'],dir),'');
  }finally{
    await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();
    fs.rmSync(home,{recursive:true,force:true});
  }
});
