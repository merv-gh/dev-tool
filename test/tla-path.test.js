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

test('declared inputs reverse only the transfer, preserving order and literal names',async()=>{
  const r=await call({steps:['kafka: consume orders.paid','postgres: READ sales.orders','pg: SELECT * FROM orders',
    'postgres: update orders','kafka: consume.events','postgres: read.logs','service: read order']});
  const d=load(r);
  assert.deepEqual(d.groups.map(g=>g.direction),['in','in','in','out','out','out','out']);
  assert.deepEqual(r.effects.slice(0,2),['Kafka → Entry · orders.paid','Postgres → Entry · sales.orders']);
  assert.equal(d.groups[2].label,'SELECT * FROM orders');
  assert.deepEqual(d.export.mapping.map(m=>m.source.firstStep),[1,2,3,4,5,6,7]);
  const explicit=load(await call({steps:['kafka-consume: a','db-read: b','postgres-read: c']}));
  assert.deepEqual(explicit.groups.map(g=>g.direction),['in','in','in']);
  for(const s of ['postgres: read','kafka: consume'])await assert.rejects(call({steps:[s]}),/Missing effect target/);
});

test('read and write at the same SQL site use one action with both directions',async t=>{
  const flowMap={entries:['start'],methods:[{id:'m',name:'copy'}],nodes:[
    {id:'start',method:'m',kind:'entry',code:'copy'},
    {id:'db',method:'m',kind:'call',code:'copyRows()',ports:['read','write']},
    {id:'end',method:'m',kind:'exit',code:'exit'}],
    edges:[{kind:'control',from:'start',to:'db'},{kind:'control',from:'db',to:'end'}],
    ports:['read','write'].map(id=>({id,callId:'db',portType:'db-'+id,boundary:{table:id+'Table'}}))};
  t.mock.method(S,'query',async()=>({operation:'flowmap',flowMap,job:'job'}));
  const result=await call({job:'job'});
  assert.equal(result.effectSites,1);
  assert.equal(load(result).groups[1].direction,'both');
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
  const queued=await call({analysis:'id',entry:'submit',lens:'effects',waitMs:0});
  assert.equal(queued.next.arguments.lens,'effects');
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
  const [reject]=data.alternatives;
  assert.equal(reject.path,1);
  assert.equal(reject.outcome,'throw');
  assert.deepEqual(reject.export,load(other).export);
  assert.equal(reject.groups.some(g=>g.effects),false);
  assert.equal(data.lens,'effects');
  assert.equal(data.omittedPaths,0);
  assert.deepEqual(other.effects,[]);
  await assert.rejects(call({job:'j',path:3}),/Choose path/);
});

test('inline data links preserve occurrence identity, hints and independent upstream and downstream slices',async()=>{
  const F=require('../web/tla-flow');
  const g=F.graph({steps:Array.from({length:6},()=>({kind:'change'})),flow:{
    parameters:[{name:'id',to:0},{name:'amount',to:1}],writes:[{name:'total',at:1},{name:'total',at:4}],
    edges:[{from:0,to:2,via:'name'},{from:1,to:2,via:'Joern'},{from:2,to:3,via:'binding'},
      {from:3,to:2,via:'callee'},{from:4,to:5,via:'expression'}],
    fields:[{name:'invoice.total',at:3,via:'setter',expression:'total'}]
  }});
  assert.deepEqual([...F.slice(g,'s1').vertices.keys()],['p1','s1','s2','s3','f0']);
  assert.deepEqual([...F.slice(g,'s4').vertices.keys()],['s4','s5']);
  assert.deepEqual(F.slice(g,'s1').edges.map(e=>e.via).sort(),['Joern','binding','callee','parameter','setter']);
  assert.equal(F.tracks(g).length,g.edges.length);
  assert.equal(F.fork({siteIds:['s1','s2','s1']},{siteIds:['s1','s2','s3']}),2);
  assert.equal(F.target({effects:[{kind:'kafka-produce',target:'{"topicExpression":"this.sentTopic"}'}]}),'this.sentTopic (expression)');
  const demo=load(await call({demo:true,lens:'data'}));
  assert.equal(demo.lens,'data');
  assert.equal(F.graph(demo).edges.length,11);
  assert.equal(F.graph(load(await call({steps:['a','b']}))).edges.length,0);
  await assert.rejects(call({demo:true,lens:'unsupported'}),{code:'DT_ARGUMENT_INVALID'});
});

test('long declared lists retain every step across batches, with isolated immutable parents',async()=>{
  const title='Order lifecycle '.repeat(16).trim();
  const first=await call({title,steps:JSON.stringify(['orders | '+'x'.repeat(10000),'kafka: consume events']),lens:'effects'});
  const next=await call({append_to:first.appendId,steps:Array.from({length:2046},(_,i)=>'postgres: INSERT '+i+' '+ '支付'.repeat(150))});
  const data=load(next);
  assert.equal(next.steps,2048);
  assert.equal(next.actions,2048);
  assert.equal(data.lens,'effects');
  assert.equal(data.title,title);
  assert.equal(data.steps[0].code.length,10000);
  assert.equal(data.export.mapping.length,2048);
  assert.equal(data.export.mapping.at(-1).source.lastStep,2048);
  assert.match(data.export.module,/Step2047 ==/);
  assert.equal(data.model.states.at(-1).id,'End');
  assert.equal(load(first).steps.length,2);
  assert.throws(()=>require('../lib/logic-model').normalize(data.model),/256 KiB/);
  await assert.rejects(call({steps:['done'],append_to:next.appendId}),/2048/);
  await assert.rejects(call({steps:'["unfinished"'}),/Incomplete steps/);
  await assert.rejects(call({steps:['x'.repeat(16385)]}),/16384/);
  await assert.rejects(call({steps:Array(2049).fill('code')}),/2048/);
  await assert.rejects(call({append_to:first.appendId}),/next list/);
  const scope={principalId:'lab-ui',storyId:'a',multiUser:true};
  const as=(user,fn)=>require('../lib/access').run({...scope,webui:{chat:'a',user}},fn);
  const owned=await as('first',()=>call({steps:['one']}));
  await assert.rejects(as('other',()=>call({append_to:owned.appendId,steps:['two']})),/appendId/);
  await assert.rejects(call({append_to:owned.appendId,steps:['two']}),/appendId/);
});
