const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const enabled=process.env.DT_SEMANTIC_LIVE_URL&&process.env.DT_SEMANTIC_LIVE_TOKEN;
test('Joern retains conditional Spring repository access and a combined return',{skip:!enabled,timeout:600000},async t=>{
  const keep=process.env.DT_EXIT_TEST_HOME;
  const home=keep||fs.mkdtempSync(path.join(os.tmpdir(),'dt-exits-live-'));
  const root=path.join(home,'project');
  fs.mkdirSync(root,{recursive:true});
  process.env.DT_HOME=home;process.env.DT_LOG='quiet';
  for(const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_WORK_DIR','DT_PASSPORTS_DIR','DT_SEMANTIC_TOKEN','DT_SEMANTIC_URL'])delete process.env[key];
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}},semantic:{url:process.env.DT_SEMANTIC_LIVE_URL,token:process.env.DT_SEMANTIC_LIVE_TOKEN}}));
  const T=require('../lib/tools');
  t.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();if(!keep)fs.rmSync(home,{force:true,recursive:true});});
  fs.writeFileSync(path.join(root,'Orders.java'),`package sales;
import dto.CheckoutResponse;
import dto.Billing;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.web.client.RestTemplate;
public class Orders {
  private Ledger ledger;
  private RestTemplate inventory;
  private KafkaTemplate<String, String> events;
  public long place(long id, long amount) {
    if (id <= 0) throw new IllegalArgumentException();
    inventory.postForObject("/reserve", id, String.class);
    long total = amount + 1;
    ledger.record(id, total);
    String message = String.valueOf(id);
    events.send("orders.placed", message);
    return total;
  }
  public long quote(long id, long tax) {
    if (id <= 0) return 0L;
    long price = ledger.lookup(id);
    long total = price + tax;
    ledger.record(id, total);
    return total;
  }
  private void fill(Billing child, long total) {
    child.setAmount(total);
  }
  public CheckoutResponse receipt(long id, boolean persist) {
    CheckoutResponse result = new CheckoutResponse();
    Billing billing = new Billing();
    result.setBilling(billing);
    long amount = ledger.lookup(id);
    fill(billing, amount);
    if (persist) ledger.record(id, amount);
    return result;
  }
}`);
  fs.writeFileSync(path.join(root,'Ledger.java'),`package sales;
import org.springframework.data.jpa.repository.Query;
public interface Ledger {
  @Query(value="select sales.price(o.amount) from sales.orders o where id = :id", nativeQuery=true)
  long lookup(long id);
  @Query(value="update sales.orders set total = :total where id = :id", nativeQuery=true)
  int record(long id, long total);
}`);
  async function settle(name,args){
    let r=await T.call(name,{...args,all:true,waitMs:0});
    for(let i=0;i<16&&['running','queued'].includes(r.state);i++)r=await T.call(name,{job:r.job,all:true,waitMs:30000});
    assert.ok(!r.error,r.error);return r;
  }
  const idx=require('../lib/codeindex').build(root,'DEMO/sales',{project:'DEMO',repo:'sales',sha:'1'.repeat(40),ref:'main'});
  const built=await settle('semantic_index',{revisionKey:idx.revisionKey,language:'java'});
  const r=await settle('entry_exits',{revisionSet:built.revisionSet,entry:'quote'});
  if(keep)fs.writeFileSync(path.join(home,'report.json'),JSON.stringify(r));
  const fx=p=>p.steps.flatMap(k=>r.sites[k].effects||[]).map(e=>e.kind+' '+e.target);
  const returns=r.paths.filter(p=>p.outcome==='return');
  assert.equal(returns.length,2);
  assert.deepEqual(fx(returns.find(p=>r.sites[p.exit].code.includes('0L'))),[]);
  const success=returns.find(p=>r.sites[p.exit].code.includes('total'));
  assert.deepEqual(fx(success),['db-read sales.orders','db-function sales.price','db-write sales.orders']);
  assert.deepEqual(success.inputs.sort(),['id','tax']);
  assert.equal(r.entry.returns,'long');
  const diagram=await settle('tla_path',{job:r.job});
  assert.equal(diagram.path,r.paths.indexOf(success)+1);
  const visual=require('../lib/results').load(new URL(diagram.view).pathname.split('/').pop()).data;
  assert.deepEqual(visual.steps.map(s=>s.code),success.steps.map(id=>r.sites[id].code));
  assert.deepEqual(visual.groups.flatMap(g=>g.effects||[]).map(e=>e.kind+' '+e.target),fx(success));
  assert.deepEqual(visual.groups.filter(g=>g.effects).map(g=>g.direction),['in','out']);
  const placed=await settle('tla_path',{revisionSet:built.revisionSet,entry:'place'});
  assert.deepEqual(placed.effects,['Service · POST /reserve','Postgres · sales.orders','Kafka · orders.placed']);
  const order=require('../lib/results').load(new URL(placed.view).pathname.split('/').pop()).data;
  assert.deepEqual(order.groups.map(g=>g.type),['Code','Service','Code','Postgres','Code','Kafka','Code']);
  assert.ok(order.steps.some(s=>s.code.includes('amount + 1')));
  assert.equal(order.steps.at(-1).kind,'return');
  assert.ok(order.flow.parameters.some(p=>p.name==='id'&&p.to===2));
  assert.ok(order.flow.edges.some(e=>order.steps[e.from].code.includes('amount + 1')&&order.steps[e.to].code.includes('record')));
  assert.equal(order.alternatives.length,1);
  assert.equal(order.alternatives[0].outcome,'throw');
  const nested=await settle('entry_exits',{revisionSet:built.revisionSet,entry:'receipt'});
  if(keep)fs.writeFileSync(path.join(home,'nested.json'),JSON.stringify(nested));
  if(process.env.DT_FEATURE_DEMO){
    fs.mkdirSync(process.env.DT_FEATURE_DEMO,{recursive:true});
    const receipt=await settle('tla_path',{job:nested.job});
    const receiptData=require('../lib/results').load(new URL(receipt.view).pathname.split('/').pop()).data;
    assert.ok(receiptData.flow.fields.some(f=>f.name==='billing.amount'));
    for(const [name,data] of [['place',order],['quote',visual],['receipt',receiptData]]){
      const html=require('../lib/views').render('tla-path',data,{title:data.title},{metaCsp:true});
      fs.writeFileSync(path.join(process.env.DT_FEATURE_DEMO,name+'.html'),html);
    }
  }
  const M=require('../web/entry-paths');
  const paths=nested.paths.map(p=>({...p,evidence:M.analyze(p,nested.sites)}));
  assert.equal(paths.length,2);
  assert.ok(paths.every(p=>p.evidence.fields.some(f=>f.f.name==='billing.amount'&&f.f.expression==='total')));
  const groups=M.profiles(paths,'billing.amount',nested.sites);
  assert.equal(groups.length,2);
  assert.deepEqual(groups.map(g=>g.sequence.length).sort(),[2,3]);
});
