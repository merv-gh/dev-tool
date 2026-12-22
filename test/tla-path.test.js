const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-tla-path-'));
Object.assign(process.env,{DT_HOME:home,DT_STATE_BACKEND:'legacy',DT_LOG:'quiet'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}}}));
const T=require('../lib/tools'), R=require('../lib/results'), S=require('../lib/semantic-code');
const call=args=>T.call('tla_path',args);
const load=r=>R.load(new URL(r.view).pathname.split('/').pop()).data;
test.after(async()=>{
  await require('../lib/isolate').stop();
  await require('../lib/state-store').close();
  fs.rmSync(home,{recursive:true,force:true});
});

test('one small call yields the complete ordered demo and a checkable finite TLA+ module',async()=>{
  const result=await call({demo:true}), data=load(result);
  assert.ok(JSON.stringify(result).length<1000);
  assert.equal(result.behaviorVerified,false);
  assert.deepEqual(data.groups.map(g=>g.type),['Code','Service','Code','Postgres','Code','Kafka','Code']);
  assert.deepEqual(data.groups[0].runs,[{name:'orders.api',start:0,count:1},{name:'orders.domain',start:1,count:2}]);
  assert.deepEqual(data.export.mapping.map(m=>[m.source.firstStep,m.source.lastStep]),[[1,3],[4,4],[5,6],[7,7],[8,8],[9,9],[10,10]]);
  const checked=require('../lib/logic-model').explore(data.model);
  assert.deepEqual(checked.paths[0].trace,data.export.mapping.map(m=>m.transition));
  assert.equal(checked.paths[0].state,'End');
  assert.match(data.export.module,/Step5 ==[\s\S]*A6_Kafka_Publish_orders_placed/);
  const tc=require('../lib/logic-tlc');
  if(tc.diagnostics().available){
    const proof=await tc.run(data.model);
    assert.equal(proof.status,'checked',proof.checker.output);
  }
  const tools=await T.schemas({profile:'semantic-read'});
  assert.equal(require('../lib/tool-search').rank(tools,'visualize TLA+ feature path with Kafka')[0].t.name,'tla_path');
});

test('repeated packages and adjacent calls remain separate, including untrusted text',async()=>{
  const attack='</script><script>prompt(1)</script>';
  const result=await call({steps:['a | first','b | second','a | third','service: stock','kafka: event','kafka: event','a | '+attack]});
  const data=load(result);
  assert.deepEqual(data.groups[0].runs.map(r=>r.name),['a','b','a']);
  assert.deepEqual(data.groups.map(g=>g.index),[0,3,4,5,6]);
  assert.equal(result.effectSites,3);
  assert.equal(data.steps.at(-1).code,attack);
  assert.ok(!require('../lib/views').render('tla-path',data).includes(attack));
  const large=await call({steps:Array(399).fill('postgres: read account')});
  assert.equal(large.omittedEffectSites,387);
  assert.equal(load(large).groups.length,399);
  for(const args of [{},{demo:true,workspace:'fake'},{job:'j',tlc:true},{job:'j',report:'0'.repeat(24)},{steps:[]},{steps:[' ']},{steps:['pg: ']},{steps:['x'],job:'other'},{demo:true,analysis:'id'},{steps:['foo'],unknown:1}])
    await assert.rejects(call(args),{code:'DT_ARGUMENT_INVALID'});
});

test('real entry traversal isolates rejection, keeps branch predicates, source and call-site order',async t=>{
  const file='src/main/java/example/orders/Orders.java';
  const m={entries:['start'],methods:[{id:'m',name:'submit',file}],nodes:[],edges:[],ports:[]};
  const add=(id,kind,code,ports=[])=>m.nodes.push({id,kind,code,ports,method:'m',file,line:m.nodes.length+1});
  add('start','entry','submit',['possible']);
  add('check','decision','valid');
  add('stop','throw','throw invalid');
  add('call','call','reserve()',['http']);
  add('record','change','row = map(order)');
  add('db','call','save(row)',['db','fn']);
  add('send','call','send(row)',['k']);
  add('ok','return','return row');
  for(const [from,to,polarity] of [['start','check'],['check','stop','false'],['check','call','true'],['call','record'],['record','db'],['db','send'],['send','ok']])
    m.edges.push({kind:'control',from,to,polarity});
  for(const [id,portType,boundary] of [['possible','db-read',{table:'uncertain'}],['http','http-egress',{service:'inventory'}],
    ['db','db-write',{table:'orders'}],['fn','db-function',{function:'total'}],['k','kafka-produce',{topic:'placed'}]])
    m.ports.push({id,portType,boundary,callId:id==='possible'?undefined:id});
  t.mock.method(S,'query',async a=>{
    if(a.job) return {operation:'flowmap',flowMap:m,job:a.job,truncated:true,gaps:[{kind:'loop-bounded'}]};
    assert.equal(a.from.name,'submit');
    return {state:'running',operation:'flowmap',job:'j'};
  });
  const queued=await call({analysis:'id',entry:'submit',waitMs:0});
  assert.equal(queued.next.tool,'tla_path');
  const r=await call(queued.next.arguments),data=load(r);
  assert.equal(r.path,2);
  assert.deepEqual(r.when,['true · valid']);
  assert.equal(data.steps[1].assume,'true');
  assert.equal(data.steps.at(-1).source.line,8);
  assert.equal(data.groups[0].label,'example.orders');
  assert.deepEqual(r.effects,['Service · inventory','Postgres · orders · total','Kafka · placed']);
  assert.equal(data.steps[0].effects[0].scope,'method');
  assert.ok(r.truncated && r.gaps.includes('loop-bounded'));
  const other=await call({job:'j',path:1});
  assert.equal(other.outcome,'throw');
  assert.deepEqual(other.effects,[]);
  await assert.rejects(call({job:'j',path:3}),/Choose path/);
});
