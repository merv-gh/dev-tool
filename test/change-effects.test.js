const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-spring-'));
for(const k of Object.keys(process.env))if(k.startsWith('DT_'))delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_RATE_PER_SEC:'0',DT_NO_DOCTOR:'1'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},scripts:{starters:false},tests:{compileCheck:false}}));
const T=require('../lib/tools'),CI=require('../lib/codeindex');
test.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();await require('../lib/observations').close();fs.rmSync(home,{recursive:true,force:true});});
function build(key,files,libs=[]){
 const dir=path.join(home,key);
 for(const [name,text] of Object.entries(files)){
  const file=path.join(dir,'src/main/java',name);
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);
 }
 CI.build(dir,key,{libs,repo:key.split('/')[1],sha:'rev-'+key});
}
const investigate=target=>T.call('change_investigate',{target,repos:'SHOP/orders'});
const starter='LIB/trace-starter';
test('possible starter advice reaches shared clients and produces reverse impacts without treating all aspects as active',async()=>{
 build('LIB/common',{'Audit.java':`package shared;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.web.client.RestTemplate;
public class Audit {
 private JdbcTemplate jdbc;
 private KafkaTemplate kafka;
 private RestTemplate rest;
 public void record(){
    jdbc.update("insert into audit.events(id) values(1)");
    kafka.send("audit.saved", "record");
    rest.postForObject("https://ledger/record", "item", String.class);
 }
}`});
 build(starter,{'Hooks.java':`package starter;
import shared.Audit;
@Aspect
public class Hooks {
 private Audit audit;
 @Pointcut("@annotation(shop.Tracked)")
 public void tracked() {}
 @AfterReturning(pointcut = "tracked()", returning = "answer")
 public void after(Object answer) { audit.record(); }
 @Around("execution(* shop..OrderService.cancel(..))")
 public void around() { audit.record(); }
 @Before("bean(special) && args(x)")
 public void dynamic() { audit.record(); }
}`});
 build('SHOP/orders',{'Other.java':`package shop;
import different.Tracked;
public class Other {
 @Tracked
 public void place() {}
}`,'OrderService.java':`package shop;
@Service
public class OrderService {
 @Tracked
 public void place() {}
 public void cancel() {}
 public void ignore() {}
}`},[{index:starter},{index:'LIB/common'}]);
 build('SHOP/unrelated',{'OrderService.java':`package shop;
@Service
public class OrderService {
 @Tracked
 public void place() {}
}`});
 const place=await investigate('OrderService#place');
 assert.ok(place.effects?.some(e=>e.kind==='kafka'&&e.target==='audit.saved'),JSON.stringify(place));
 assert.ok(place.effects.some(e=>e.kind==='table'&&e.target==='audit.events'));
 assert.ok(place.effects.some(e=>e.kind==='http'&&e.target.includes('RestTemplate')));
 assert.ok(place.effects.every(e=>e.advice.phase==='AfterReturning'&&e.via.includes('Hooks#after')));
 assert.ok(place.gaps.some(g=>g.kind==='unsupported-pointcut'));
 assert.ok(place.gaps.some(g=>g.kind==='proxy-activation-unverified'));
 const cancel=await investigate('OrderService#cancel');
 assert.equal(cancel.effects[0].advice.phase,'Around');
 assert.deepEqual((await investigate('OrderService#ignore')).effects,[]);
 assert.deepEqual((await investigate('Other#place')).effects,[]);
 const flow=require('../lib/flows').from(['SHOP/orders'],'shop.OrderService#place');
 assert.equal(flow.out.possibleAdvice[0].phase,'AfterReturning');
 const reversePreview=await investigate('topic:audit.saved');
 assert.ok(reversePreview.nearest.some(line=>line.includes('possible-advice')&&line.includes('OrderService#place')));
 assert.ok(reversePreview.gaps.some(g=>g.kind==='proxy-activation-unverified'));
 const reverse=require('../lib/impact').impact('topic:audit.saved',{env:'dev'});
 assert.ok(reverse.items.some(i=>i.repo==='SHOP/orders'&&i.name==='OrderService#place'&&i.edge.kind==='possible-advice'));
 assert.ok(!reverse.items.some(i=>i.repo==='SHOP/unrelated'));
});
test('the live proxy fixture exposes the three boundaries even though the service body never calls them',async()=>{
 const root=path.join(__dirname,'fixtures/spring-effects/src/main/java');
 for(const [key,pkg,libs] of [['PIN/common','shared',[]],['PIN/starter','starter',[]],['PIN/app','shop',[{index:'PIN/common'},{index:'PIN/starter'}]]]){
  build(key,Object.fromEntries(fs.readdirSync(path.join(root,pkg)).map(file=>[file,fs.readFileSync(path.join(root,pkg,file),'utf8')])),libs);
 }
 const result=await T.call('change_investigate',{target:'Orders#place',repos:'PIN/app'});
 assert.deepEqual(result.effects.map(e=>e.kind).sort(),['http','kafka','table'],JSON.stringify(result.effects));
 assert.ok(result.effects.every(e=>e.advice.phase==='AfterReturning'&&e.via.includes('OrderAspect#onSuccess')));
 assert.match(result.summary,/@shop.Tracked marks Orders#place/);
 assert.match(result.summary,/OrderAspect#onSuccess is @AfterReturning advice after a successful return/);
 assert.match(result.summary,/POST \/record/);
 assert.ok(result.effects.every(e=>e.advice.matchedMethod==='Orders#place'));
 assert.ok(result.effects.some(e=>e.route==='POST /record'));
 assert.ok(result.effects.some(e=>e.target==='orders.audit'));
 assert.ok(result.effects.some(e=>e.target==='audit_log'));
});
test('a repository slug cannot silently redirect checkout-scoped investigation',async()=>{
 await assert.rejects(T.call('change_investigate',{target:'Orders#place',workspace:'PIN/app'}),/set repos.*omit workspace/);
});
test('clean checkout generates its entry, aspect, scratch schema and targets from the graph',async()=>{
 const W=require('../lib/workspace'),{id}=await W.create({name:'clean'});
 const root=W.checkId(id).path;
 fs.cpSync(path.join(__dirname,'fixtures/spring-effects/src/main'),path.join(root,'src/main'),{recursive:true});
 W.reindex(id);
 const files=['src/main/java/shared/Audit.java'];
 const {required}=require('../lib/behavior-proof').discover(id,files);
 const {input,ddl}=require('../lib/automatic-behavior').plan(id,files,required);
 assert.deepEqual(input.aspects,['starter.OrderAspect']);
 assert.deepEqual(input.entries.map(e=>e.type+'#'+e.method),['shop.Orders#place','shop.Orders#selfCall']);
 assert.deepEqual(input.topics,['orders.audit']);
 assert.ok(input.http);
 assert.ok(ddl.includes('create table audit_log (order_id text)'));
 assert.throws(()=>require('../lib/automatic-behavior').plan(id,files,['table a; drop table b']),/Unsupported table/);
 assert.equal(fs.existsSync(path.join(root,'src/test')),false);
});

test('reactor plans start at the application and include the read dependency of starter advice',async()=>{
 const W=require('../lib/workspace');
 const {id}=await W.create({name:'reactor-plan'}),dir=W.checkId(id).path;
 fs.cpSync(path.join(__dirname,'fixtures/spring-reactor'),dir,{recursive:true});
 W.reindex(id);
 const files=['common/src/main/java/shared/Audit.java'];
 const {required,gaps}=require('../lib/behavior-proof').discover(id,files);
 assert.deepEqual(gaps,[]);
 assert.deepEqual(required,['http POST ledger.invalid/record','kafka orders.audit','table orders']);
 const {input,fixtures}=require('../lib/automatic-behavior').plan(id,files,required);
 assert.equal(input.boot,true);
 assert.deepEqual(input.entries.map(e=>e.type+'#'+e.method),['shop.Orders#place','shop.Orders#selfCall']);
 assert.deepEqual(input.tables,['orders','approvals']);
 assert.equal(fixtures[0].where,'order_id');
});
test('Jackson tree reads preserve proof while an unindexed internal path call still blocks it',()=>{
 const id='event-parser';
 build('work/'+id,{'Parser.java':`package example;
import com.fasterxml.jackson.databind.JsonNode;
public class Parser {
 public void parse(JsonNode envelope){ envelope.path("value"); }
}`, 'Router.java':`package example;
import internal.gateway.Client;
public class Router {
 public void route(Client client){ client.path("value"); }
}`});
 const {discover}=require('../lib/behavior-proof');
 assert.deepEqual(discover(id,['src/main/java/Parser.java']).gaps,[]);
 assert.deepEqual(discover(id,['src/main/java/Router.java']).gaps,['unindexed-call']);
});
