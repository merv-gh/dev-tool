const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-ports-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},scripts:{starters:false}}));
const T=require('../lib/tools'),CI=require('../lib/codeindex'),W=require('../lib/workspace');
test.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();fs.rmSync(home,{recursive:true,force:true});});

test('service_boundaries inventories the whole reactor, pages, times warm scans and shows changes',async t=>{
  const {id}=await W.create({name:'inventory'}),dir=W.checkId(id).path;
  fs.cpSync(path.join(__dirname,'fixtures/spring-reactor'),dir,{recursive:true});
  const run=async args=>{
    const params={workspace:id,...args};
    let result=await T.call('service_boundaries',params);
    while(result.state==='running')result=await T.call('service_boundaries',{...params,job:result.job});
    assert.ifError(result.error);
    return result;
  };
  const first=await run({limit:2});
  assert.equal(first.nextOffset,2,JSON.stringify(first));
  assert.equal(first.counts['kafka-produce'],1);
  assert.ok(first.counts['db-write']&&first.counts['db-read']&&first.counts['possible-advice']&&first.counts['http-egress'],JSON.stringify(first));
  const next=await run({snapshot:first.snapshot,offset:2});
  assert.equal(next.cacheHit,true);
  assert.equal(next.items.length+2,first.total);
  t.diagnostic(JSON.stringify({cold:first.timings,warm:next.timings}));
  const writer=path.join(dir,'common/src/main/java/shared/Audit.java');
  fs.writeFileSync(writer,fs.readFileSync(writer,'utf8').replace('orders.audit','orders.new'));
  const delta=await run({compare:first.snapshot,kind:'kafka-produce'});
  assert.deepEqual(delta.items.map(x=>[x.change,x.target]),[['added','orders.new'],['removed','orders.audit']]);
  assert.notEqual(delta.snapshot,first.snapshot);
  fs.writeFileSync(writer,fs.readFileSync(writer,'utf8').replace('new Event(order)','new Event(order.toString())'));
  const payload=await run({compare:delta.snapshot,kind:'kafka-produce'});
  assert.deepEqual(payload.items.map(r=>r.change),['modified']);
  await assert.rejects(run({snapshot:first.snapshot,offset:2}),/current snapshot/);
});

test('service_boundaries retains HTTP handlers, consumers, and over 40 destinations without a preview cut',async()=>{
  const repo='SHOP/notifications',dir=path.join(home,'notifications'),src=path.join(dir,'src/main/java');
  fs.mkdirSync(src,{recursive:true});
  fs.writeFileSync(path.join(src,'Notify.java'),`package shop;
import org.springframework.kafka.core.KafkaTemplate;
@RestController
public class Notify {
 private KafkaTemplate events;
 @KafkaListener(topics="inbox")
 public void listen(String value){send(value);}
 @PostMapping("/notify")
 public void send(String value){
 ${Array.from({length:65},(_,i)=>'events.send("delivery.'+i+'",value);').join('\n')}
 }
}`);
  CI.build(dir,repo,{repo:'notifications',sha:'rev'});
  const scan=a=>T.call('service_boundaries',{repo,...a});
  const r=await scan({limit:100});
  assert.equal(r.counts['kafka-produce'],65,JSON.stringify(r.counts));
  assert.ok(r.counts['kafka-consume']&&r.counts['http-ingress']);
  assert.equal((await scan({})).cacheHit,true);
  await assert.rejects(scan({service:'wrong'}),/exactly one|must match|oneOf|invalid/i);
  await assert.rejects(scan({joern:true}),/Joern/);
  await assert.rejects(scan({compare:'bad'}),/unavailable/);
  await assert.rejects(scan({repo:'unknown'}),/indexed/);
});

test('passport without code returns declared sites and a visible source gap',async()=>{
  const file=path.join(home,'passports','pay','passport.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify({service:'pay',env:'dev',effective:{endpoints:[{method:'GET',path:'/pay',file:'Pay.java',line:9}]}}));
  const result=await T.call('service_boundaries',{service:'pay',env:'dev'});
  assert.equal(result.items[0].target,'GET /pay');
  assert.deepEqual(result.gaps,['missing-code-index']);
});
test('a later index repairs a passport code gap only for the matching commit',async()=>{
  const dir=path.join(home,'late'),key='SHOP/late',sha='a'.repeat(40);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'Late.java'),'public class Late {}');
  CI.build(dir,key,{project:'SHOP',repo:'late',sha});
  const file=path.join(home,'passports','late','passport.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const save=sha=>fs.writeFileSync(file,JSON.stringify({service:'late',env:'dev',repo:{project:'SHOP',repo:'late',sha},codeIndex:{error:'fetch failed'},effective:{}}));
  const scan=()=>T.call('service_boundaries',{service:'late',env:'dev'});
  save('b'.repeat(40));
  assert.deepEqual((await scan()).gaps,['missing-code-index']);
  save(sha);
  assert.equal((await scan()).revisions[0].sha,sha);
});
