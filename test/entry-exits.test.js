const test=require('node:test'),assert=require('node:assert/strict');
const {report,preview}=require('../lib/entry-exits');
const source={file:'src/Order Service.java',repo:'SHOP/orders',sha:'1'.repeat(40),line:10};
function graph(){
  const m={nodes:[],edges:[],ports:[],entries:['start'],methods:[
    {...source,id:'order',name:'quote',returnType:'long',parameters:[{index:1,name:'id'},{index:2,name:'tax'}]},
    {...source,id:'library',repo:'CORE/data',name:'price',returnType:'long',parameters:[{index:1,name:'key'}]}
  ]};
  const add=(id,kind,code,extra={})=>m.nodes.push({...source,id,kind,code,method:'order',...extra});
  add('start','entry','quote');
  add('guard','decision','id < 1');
  add('reject','return','return 0;');
  add('invoke','call','price(id)',{reads:['id']});
  add('assign','change','long value = price(id) + tax',{changes:[{target:'value',expression:'price(id) + tax'}],reads:['id','tax']});
  add('publish','call','events.send(value)',{ports:['k'],reads:['value']});
  add('ok','return','return value;',{reads:['value']});
  const lib={method:'library',repo:'CORE/data',file:'Price.java',sha:'2'.repeat(40)};
  add('helper','entry','price',lib);
  add('check','decision','key == 9',lib);
  add('bad','throw','throw new Missing();',lib);
  add('read','call','query("select sales.price(amount) from sales.orders", key)',{...lib,reads:['key'],arguments:[{expression:'"select sales.price(amount) from sales.orders"'}]});
  add('out','return','return query("select sales.price(amount) from sales.orders", key);',{...lib,reads:['key']});
  m.ports.push({id:'k',portType:'kafka-produce',callId:'publish',boundary:{topic:'totals'}});
  for(const [from,to,polarity] of [['start','guard'],['guard','reject','true'],['guard','invoke','false'],['invoke','assign'],['assign','publish'],['publish','ok'],['helper','check'],['check','bad','true'],['check','read','false'],['read','out']])
    m.edges.push({kind:'control',from,to,polarity});
  m.edges.push({kind:'call',from:'invoke',to:'helper',bindings:[{expression:'id',parameter:'key'}]},
    {kind:'data',from:'invoke',to:'assign'},{kind:'data',from:'publish',to:'ok'},{kind:'data',from:'read',to:'out'});
  return m;
}
test('only the root listener receives Kafka input, once per diagram path',()=>{
  const flowMap=graph();
  for(const id of ['start','helper']){
    flowMap.nodes.find(n=>n.id===id).ports=[id];
    flowMap.ports.push({id,portType:'kafka-consume',boundary:{topic:id+'.events'}});
  }
  const ordinary=report({flowMap},'');
  assert.equal(ordinary.sites[ordinary.paths[0].steps[0]].effects,undefined);
  const r=report({flowMap},'',{diagram:true});
  for(const path of r.paths){
    const incoming=path.steps.flatMap(k=>r.sites[k].effects||[]).filter(e=>e.kind==='kafka-consume');
    assert.deepEqual(incoming.map(e=>[e.scope,e.target]),[['entry','start.events']]);
  }
});
test('inlines helper returns, keeps negative paths isolated and distinguishes producers from other consumers',()=>{
  const r=report({flowMap:graph()},'https://bb.example/scm');
  assert.equal(r.paths.length,3);
  const [reject,bad,ok]=r.paths;
  assert.equal(bad.outcome,'throw');
  const effects=p=>p.steps.flatMap(k=>r.sites[k].effects||[]);
  assert.deepEqual(effects(reject),[]);assert.deepEqual(effects(bad),[]);
  assert.deepEqual(effects(ok).map(e=>e.target),['sales.orders','sales.price','totals']);
  assert.deepEqual(ok.inputs.sort(),['id','tax']);
  const sources=ok.sources.map(k=>r.sites[k]);
  assert.ok(sources.some(s=>s.method==='price'&&s.kind==='return'));
  assert.ok(!sources.some(s=>s.code.includes('send')));
  assert.ok(ok.links.some(l=>l[2]==='Joern'));
  assert.ok(ok.links.some(l=>l[2]==='name'));
  assert.equal(r.sites[bad.exit].source.url,'https://bb.example/scm/projects/CORE/repos/data/browse/Price.java?at='+'2'.repeat(40)+'#10');
  assert.equal(r.sites[ok.exit].type,'long');
  assert.deepEqual(ok.steps.map(k=>r.sites[k].assume).filter(Boolean),['false','false']);
  assert.equal(preview(r).pathCount,3);
});
test('loops, missing continuations and workspace lines are reported without false exits or commit links',()=>{
  const m=graph();m.methods[0].workspace='editing';
  m.edges=m.edges.filter(e=>e.from!=='publish');
  m.edges.push({kind:'control',from:'publish',to:'guard'});
  const r=report({flowMap:m},'https://bb.example');
  assert.ok(r.truncated&&r.gaps.includes('loop-bounded'));
  assert.ok(!r.entry.source.url);
  assert.ok(!r.paths.some(p=>r.sites[p.exit].code==='return value;'));
  const incomplete=graph();incomplete.edges=incomplete.edges.filter(e=>e.from!=='invoke'||e.kind!=='control');
  assert.ok(report({flowMap:incomplete}).paths.some(p=>p.outcome==='incomplete'));
});
test('native PostgreSQL functions survive resolution even without a table',()=>{
  const R=require('../lib/semantic-repository');
  const target={owner:'sales.Ledger',file:'Ledger.java',line:4,abstract:true};
  const resolve=R.resolver([{...target,queries:[{name:'price',start:3,end:5,native:true,sql:'select sales.price(:id)'}]}]);
  const [port]=resolve({id:'r',name:'price'},target);
  assert.equal(port.portType,'db-function');
  assert.deepEqual(port.boundary,{schema:'sales',function:'price'});
});
test('a DTO combines independently assigned fields without an obsolete value',()=>{
  const m=graph();m.edges=[];m.nodes=[];m.ports=[];
  for(const [id,kind,code,reads,changes] of [
    ['start','entry','quote',[]],['old','call','dto.setTax(0)', ['dto']],
    ['tax','call','dto.setTax(tax)',['dto','tax']],
    ['id','change','dto.id = id',['dto','id'],[{target:'dto.id',expression:'id'}]],
    ['done','return','return dto;',['dto']]
  ]){
    if(m.nodes.length)m.edges.push({kind:'control',from:m.nodes.at(-1).id,to:id});
    m.nodes.push({...source,id,method:'order',kind,code,reads,changes});
  }
  const r=report({flowMap:m});
  assert.deepEqual(r.paths[0].inputs.sort(),['id','tax']);
  assert.deepEqual(r.paths[0].sources.map(id=>r.sites[id].code),['dto.setTax(tax)','dto.id = id','return dto;']);
});
test('Spring procedures use physical names and leave named JPA mappings unresolved',()=>{
  const R=require('../lib/semantic-repository'),facts=[];
  R.collect(facts,'Calls.java',Buffer.from(`package sales;
public interface Calls {
 @Procedure(procedureName = "sales.close_order")
 void close(long id);
 @Procedure(name = "NamedMapping")
 void other(long id);
}`));
  const resolve=R.resolver(facts),target={owner:'sales.Calls',file:'Calls.java',line:4,abstract:true};
  assert.deepEqual(resolve({name:'close',id:'1'},target)[0].boundary,{schema:'sales',function:'close_order'});
  assert.deepEqual(resolve({name:'other',id:'2'},{...target,line:6}),[]);
});
test('a later throw never inherits the earlier return of the same helper',()=>{
  const m=graph();
  const read=m.nodes.find(n=>n.id==='read');
  const failure=m.nodes.find(n=>n.id==='bad');
  read.kind='return';read.code='return key;';read.arguments=[];
  failure.kind='change';failure.code='long missing = key';failure.reads=['key'];
  m.nodes.push({...failure,id:'throw',kind:'throw',code:'throw error(key)'});
  m.edges.push({kind:'control',from:'bad',to:'throw'});
  m.edges=m.edges.filter(e=>e.from!=='invoke'||e.kind==='call');
  m.edges.push({kind:'control',from:'invoke',to:'ok'});
  m.edges.reverse(); // complete the nested return before processing the throw
  const r=report({flowMap:m});
  const thrown=r.paths.find(p=>p.outcome==='throw');
  assert.deepEqual(r.paths.map(p=>p.outcome),['return','return','throw']);
  assert.ok(!thrown.links.some(l=>l[2]==='callee'));
  assert.ok(!thrown.sources.some(id=>r.sites[id].kind==='return'));
});
test('wide output retains branch-specific field sources without repeating field values on every path',()=>{
  const r=require('./helpers/wide-exits')();
  assert.equal(r.paths.length,64);
  assert.equal(r.truncated,false);
  const fields=p=>p.output.map(([id,i])=>r.sites[id].fields[i]);
  assert.equal(r.paths.filter(p=>fields(p).length===42).length,32);
  assert.equal(r.paths.filter(p=>fields(p).some(f=>f.name==='invoiceId')).length,32);
  const assignments=new Set();
  for(const p of r.paths){
    const [id]=p.output.find(([id,i])=>r.sites[id].fields[i].name==='amount');
    for(const [a,b] of p.links)if(b===id)assignments.add(r.sites[a].code);
  }
  assert.deepEqual([...assignments].sort(),['total = price + serviceFee','total = price - memberDiscount']);
  assert.ok(JSON.stringify(preview(r)).length<16000);
});
test('builder values and constructor positions respect nested expressions and quoted commas',()=>{
  function fields(code){
    const m=graph();m.nodes.find(n=>n.id==='reject').code=code;
    const r=report({flowMap:m});
    return r.paths[0].output.map(([id,i])=>r.sites[id].fields[i]);
  }
  assert.deepEqual(fields('return Order.builder().id(id).total(add(price, tax)).build();').map(f=>[f.name,f.expression]),[['id','id'],['total','add(price, tax)']]);
  assert.deepEqual(fields('return new Order("A,B", add(price, tax));').map(f=>f.name),['Argument 1','Argument 2']);
});

function replay(steps){
  const m=graph();m.nodes=[];m.edges=[];m.ports=[];
  for(const [i,[kind,code,change]] of [['entry','quote'],...steps].entries()){
    const id=i?'step'+i:'start';
    if(i)m.edges.push({kind:'control',from:m.nodes.at(-1).id,to:id});
    m.nodes.push({...source,id,method:'order',kind,code,reads:code.match(/[\w$]+/g),changes:change?[{target:change[0],expression:change[1]}]:[]});
  }
  const r=report({flowMap:m});
  return {r,values:Object.fromEntries(r.paths[0].output.map(([id,i])=>{const f=r.sites[id].fields[i];return [f.name,f.expression];}))};
}
test('nested aliases preserve object identity through replacement, late changes and cycles',()=>{
  const {values,r}=replay([
    ['call','child.setId(1)'],['call','dto.setLeft(child)'],['call','dto.setRight(child)'],
    ['change','alias = child',['alias','child']],['call','alias.setId(2)'],
    ['change','child = new Node()',['child','new Node()']],['call','child.setId(3)'],
    ['call','dto.setThird(child)'],['call','child.setBack(dto)'],
    ['change','dto.shipping.address.id = 4',['dto.shipping.address.id','4']],
    ['call','dto.getBilling().setId(5)'],['return','return dto;']
  ]);
  assert.equal(values['left.id'],'2');assert.equal(values['right.id'],'2');
  assert.equal(values['third.id'],'3');assert.equal(values['shipping.address.id'],'4');
  assert.equal(values['billing.id'],'5');assert.ok(r.gaps.includes('field-cycle'));
  const reset=replay([['call','dto.setLeft(child)'],['call','child.setId(9)'],['call','dto.setLeft(null)'],['return','return dto;']]);
  assert.deepEqual(reset.values,{left:'null'});
});
test('nested builders, constructors and literal lists preserve separate element paths',()=>{
  const {values}=replay([['return','return ResponseEntity.ok(Receipt.builder().lines(List.of(Line.builder().id(a).build(), new Line(b, c))).build());']]);
  assert.equal(values['lines[0].id'],'a');
  assert.equal(values['lines[1].Argument 2'],'c');
});
test('one field source can have different effect sequences across paths',()=>{
  const model=require('../web/entry-paths'),r=require('./helpers/wide-exits')(true);
  const paths=r.paths.map(p=>({...p,evidence:model.analyze(p,r.sites)}));
  const rows=paths.filter(p=>p.steps.some(id=>r.sites[id].code==='total = price - memberDiscount'));
  assert.equal(rows.length,32);
  assert.ok(rows.every(p=>p.evidence.fields.some(x=>x.f.name==='shipping.address.city')));
  const sets=model.profiles(rows,'billing.amount',r.sites);
  assert.deepEqual(sets.map(g=>g.paths.length),[16,16]);
  for(const group of sets){
    assert.equal(group.sequence.at(-1).relation,'shared source');
    assert.equal(group.sequence[0].relation,'same path');
  }
  assert.deepEqual(sets.map(g=>g.sequence.length).sort(),[2,3]);
  const blocks=model.blocks(rows[0],paths);
  assert.deepEqual(blocks.flatMap(b=>b.steps),rows[0].steps);
  assert.ok(blocks.some(b=>b.shared&&b.steps.length>=36));
});
test('effect grouping preserves no-op paths, order and repeated occurrences',()=>{
  const model=require('../web/entry-paths'),sites={x:{effects:[{}]},y:{effects:[{}]}};
  const paths=[[],['x','y'],['y','x'],['x','x','y'],['x','y']].map(steps=>{
    const p={steps,links:[]};return {...p,evidence:model.analyze(p,sites)};
  });
  assert.deepEqual(model.profiles(paths,'id',sites).map(g=>g.paths.length),[1,2,1,1]);
  assert.deepEqual(model.blocks(paths[3],paths).flatMap(b=>b.steps),paths[3].steps);
});
test('a shared field changes its linked effects only when a consumer or producer changes',()=>{
  const model=require('../web/entry-paths');
  const sites={a:{fields:[{name:'a',expression:'id'}]},b:{fields:[{name:'b',expression:'name'}]},
    update:{effects:[{kind:'db-write'}]},audit:{effects:[{kind:'kafka-produce'}]}};
  const base={steps:['a','b','audit'],links:[],output:[['a',0,0],['b',0,1]],outcome:'return'};
  const alt={...base,steps:['a','b','update','audit'],links:[['a','update']],linkOffsets:[[0,2]]};
  const x=model.analyze(base,sites),y=model.analyze(alt,sites);
  assert.notEqual(x.fields[0].linkKey,y.fields[0].linkKey);
  assert.equal(x.fields[1].linkKey,y.fields[1].linkKey);
});
test('two invocations of one helper populate different nested receivers and keep their producer occurrences',()=>{
  const m=graph();m.nodes=[];m.edges=[];m.ports=[];
  for(const [id,kind,code,method='order'] of [
    ['start','entry','quote'],['left','call','fill(a, id)'],['right','call','fill(b, tax)'],
    ['one','call','dto.setLeft(a)'],['two','call','dto.setRight(b)'],['done','return','return dto;'],
    ['helper','entry','fill','library'],['setter','call','setValue(key)','library'],['exit','exit','Method exit','library']
  ])m.nodes.push({...source,id,kind,code,method,reads:code.match(/[\w$]+/g),receiver:id==='setter'?'target':undefined});
  for(const chain of [['start','left','right','one','two','done'],['helper','setter','exit']])
    for(let i=1;i<chain.length;i++)m.edges.push({kind:'control',from:chain[i-1],to:chain[i]});
  for(const [from,expression] of [['left','a'],['right','b']])m.edges.push({kind:'call',from,to:'helper',bindings:[{parameter:'target',expression},{parameter:'key',expression:from==='left'?'id':'tax'}]});
  const r=report({flowMap:m}),p=r.paths[0],model=require('../web/entry-paths');
  const fields=model.analyze(p,r.sites).fields.filter(f=>f.f.name.endsWith('.value'));
  assert.deepEqual(fields.map(f=>f.f.name),['left.value','right.value']);
  assert.equal(fields[0].id,fields[1].id);
  assert.notEqual(fields[0].i,fields[1].i);
  assert.deepEqual(fields.map(f=>f.from.map(k=>r.sites[k].code)),[['fill(a, id)'],['fill(b, tax)']]);
});

test('diagram exposes all local dependencies including parameter uses and callee returns without changing ordinary reports',()=>{
  const raw={flowMap:graph()};
  assert.equal(report(raw).paths.at(-1).flow,undefined);
  const r=report(raw,null,{diagram:true}),ok=r.paths.at(-1);
  const site=i=>r.sites[ok.steps[i]];
  assert.ok(ok.flow.edges.some(e=>e.via==='callee'&&site(e.from).kind==='return'&&site(e.to).code==='price(id)'));
  assert.ok(ok.flow.edges.some(e=>e.via==='binding'&&site(e.to).method==='price'));
  assert.ok(ok.flow.parameters.some(p=>p.name==='tax'&&site(p.to).kind==='change'));
  assert.ok(ok.flow.writes.some(w=>w.name==='value'&&site(w.at).kind==='change'));
  assert.deepEqual(r.paths[0].flow.edges,[]);
});
