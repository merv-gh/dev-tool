const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-suggest-'));
process.env.DT_HOME=home;process.env.DT_STATE_BACKEND='legacy';process.env.DT_RATE_PER_SEC='0';process.env.DT_LOG='quiet';
for(const k of ['DT_TOOLS','DT_CONFIG_DIR','DT_CACHE_DIR','DT_WORK_DIR','DT_PASSPORTS_DIR','DT_SEMANTIC_URL','DT_RUNNER_URL'])delete process.env[k];
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},semantic:process.env.DT_SEMANTIC_LIVE_URL?{url:process.env.DT_SEMANTIC_LIVE_URL,token:process.env.DT_SEMANTIC_LIVE_TOKEN}:undefined}));
const T=require('../lib/tools'),W=require('../lib/workspace'),S=require('../lib/test-suggestions');
test.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});
async function open(){
  const src=path.join(home,'remote'),dir=path.join(src,'src/main/java/example');
  fs.mkdirSync(dir,{recursive:true});
  const pom=fs.readFileSync(path.join(__dirname,'fixtures/shipping-service/pom.xml'),'utf8').replace(/.*acme-dictionary.*\n/,'');
  fs.writeFileSync(path.join(src,'pom.xml'),pom);
  fs.writeFileSync(path.join(dir,'Payment.java'),'package example;\npublic record Payment(int amount, boolean blocked, String customer) {}\n');
  fs.writeFileSync(path.join(dir,'Payments.java'),`package example;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

@Component
public class Payments {
    private final KafkaTemplate<String, String> kafka;
    public Payments(KafkaTemplate<String, String> kafka) {
        this.kafka = kafka;
    }
    @KafkaListener(topics = "payments")
    public void receive(Payment event) {
        if (event.amount() <= 0) return;
        if (event.blocked()) return;
        kafka.send("approved", event.customer());
    }
}`);
  fs.writeFileSync(path.join(dir,'Application.java'),`package example;
import org.springframework.boot.autoconfigure.SpringBootApplication;
@SpringBootApplication
public class Application {}`);
  fs.writeFileSync(path.join(dir,'Api.java'),`package example;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.http.ResponseEntity;

@RestController
public class Api {
    private final KafkaTemplate<String, String> kafka;
    public Api(KafkaTemplate<String, String> kafka) { this.kafka = kafka; }
    @PostMapping("/submit")
    public ResponseEntity<Void> submit(@RequestBody Payment event, @RequestHeader("X-App") String app) {
        if (event.amount() <= 0) return ResponseEntity.badRequest().build();
        kafka.send("created", event.customer());
        return ResponseEntity.ok().build();
    }
}`);
  const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.test',...args],{cwd:src,stdio:'pipe'});
  git('init','-b','main');git('add','.');git('commit','-m','initial');
  return W.open({project:'PAY',repo:'payments',ref:'main',url:'file://'+src,libraries:false});
}
test('suggestions use the working tree and build record variants without writing test files',async()=>{
  const {id:workspace}=await open();
  const inventory=await T.call('test_suggest',{workspace});
  assert(inventory.entries.some(x=>x.entry==='kafka payments'));
  assert(inventory.entries.some(x=>x.entry==='POST /submit'));
  const api=await T.call('test_suggest',{workspace,target:'POST /submit'});
  const request=api.files.at(-1).content;
  assert.match(request,/header\("X-App"/);
  assert(request.includes('TestData.json(TestData.with(TestData.payment(), "amount", 0))'));
  assert.match(request,/status\(\).isBadRequest\(\)/);
  const draft=await T.call('test_suggest',{workspace,target:'kafka payments'});
  if(process.env.DT_SEMANTIC_LIVE_URL){
    assert(draft.revisionSet,JSON.stringify(draft.warnings));
    assert.equal(draft.plan.guards[0]?.source,'joern',JSON.stringify({warnings:draft.warnings,plan:draft.plan}));
    assert(draft.plan.effects.some(e=>e.type==='kafka-produce'),JSON.stringify(draft.plan));
  }
  assert.equal(draft.files.length,2);
  assert.match(draft.files[0].content,/new Payment\(/);
  const code=draft.files[1].content;
  assert.match(code,/TestData.with\(TestData.payment\(\), "amount", 0\)/);
  assert.equal(draft.plan.cases.length,3);
  assert.match(code,/"blocked", true/);
  assert.match(code,/assertFalse\(mockingDetails\(kafka\)/);
  assert(!draft.plan.checks[0].negative.includes('"approved"'),'rejection must also catch a send to a different topic');
  assert.match(code,/assertTrue\(mockingDetails\(kafka\)/);
  assert.match(code,/"approved".equals/);
  assert(code.includes('verify(kafka).send("approved", input1.customer());'));
  assert(!fs.existsSync(path.join(W.checkId(workspace).path,'src/test')));
  assert.equal((await T.call('tool_search',{query:'suggest tests'})).tools[0].name,'test_suggest');
  if(process.env.DT_SUGGEST_MAVEN){
    const cwd=W.checkId(workspace).path;
    for(const f of [...draft.files,api.files.at(-1)]){
      const file=path.join(cwd,f.path);
      fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,f.content);
    }
    const jacoco='org.jacoco:jacoco-maven-plugin:0.8.10:';
    execFileSync('mvn',['-B','-o','-Dtest=PaymentsReceiveFlowTest,ApiSubmitFlowTest',jacoco+'prepare-agent','test',jacoco+'report'],{cwd,stdio:'inherit'});
    const coverage=fs.readFileSync(path.join(cwd,'target/site/jacoco/jacoco.csv'),'utf8');
    assert.match(coverage,/,Api,0,\d+,0,2,/);
    assert.match(coverage,/,Payments,0,\d+,0,4,/);
  }
  const file=path.join(W.checkId(workspace).path,'src/main/java/example/Payments.java');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('event.blocked()', 'event.customer().isBlank()'));
  const changed=await T.call('test_suggest',{workspace,target:'Payments#receive'});
  assert.notEqual(changed.sourceDigest,draft.sourceDigest);
  assert(changed.plan.guards.some(g=>g.condition.includes('isBlank')));
  assert(changed.plan.cases.some(c=>c.todo?.includes('Construct')));
  assert.match(changed.files.at(-1).content,/Disabled.*Review branch assumptions/);
});

test('forwarded Joern arguments can drive a helper guard, transformed arguments remain open',()=>{
  const base={file:'Api.java',fragments:[],sites:[],calls:[],params:[{index:1,name:'payment'}]};
  const entry={...base,method:'example.Api#submit'};
  const root={...base,id:'a',name:'example.Api.submit:void(Payment)',calls:[{target:'b',args:[{index:1,code:'payment'}]}]};
  const helper={...base,id:'b',name:'lib.Handler.accept:void(Payment)',params:[{index:1,name:'value'}],
    fragments:[{line:7,kind:'guard',control:'IF',code:'value.amount() >= 5'}]};
  const graph=new Map([['a',root],['b',helper]]);
  const resolve=()=>S.solve(S.trace(graph,entry).guards[0],[{name:'payment',type:'Payment',expr:'TestData.payment()'}],()=> 'long');
  assert.deepEqual(resolve().map(x=>x.value),['5L','4L']);
  root.calls[0].args[0].code='transform(payment)';
  assert.equal(resolve(),undefined);
});
