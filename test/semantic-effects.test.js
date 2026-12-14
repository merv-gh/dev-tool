const test=require('node:test'),assert=require('node:assert/strict');
const {statement,summarize}=require('../lib/semantic-effects');
function db(sql,...args){
  return {type:'db-write',sql,inputs:Object.fromEntries(args.map((a,i)=>['Parameter '+(i+1),a])),file:'Db.java',line:9};
}
test('field assignments keep nested SQL, quoted commas, placeholders and row selection distinct',()=>{
 const s=statement(db("update sales.orders o set state = sales.decide(?, coalesce(?, '?,bar')), total = ? where id = ? returning id",'order.state','fallback','sum','id'));
 assert.equal(s.table,'sales.orders');assert.equal(s.condition,'id = id');
 assert.deepEqual([...s.functions],['sales.decide','coalesce']);
 assert.deepEqual([...s.fields],[['state',"sales.decide(order.state, coalesce(fallback, '?,bar'))"],['total','sum']]);
 const insert=statement(db('insert into sales.orders (id, state) values (?, state_for(?, 1))','id','user'));
 assert.equal(insert.fields.get('state'),'state_for(user, 1)');
 assert.equal(statement(db('insert into t (id) values (1),(2)')).fields.size,0);
 assert.equal(statement(db('UPDATE t SET x = ? WHERE y = ?','array')).fields.get('x'),'?');
 assert.equal(statement(db('update t set x=1; delete from t')),undefined);
});
test('retained SQL and matching observed fields group by destination with unchanged readers',()=>{
 const before=db('update sales.orders set state = old_fn(?)','oldState'),after=db('update sales.orders set state = new_fn(?)','newState');
 const rows=[{category:'port',handler:'Store.save',before,after}];
 const observed={key:'table sales.orders',id:'case',index:1,beforeCount:1,afterCount:1,before:{'/after/state':'null','/after/id':'1'},after:{'/after/state':'"OK"','/after/id':'1'}};
 const [g]=summarize({rows,observations:{events:[observed]},sqlContext:[{target:'sales.orders',columns:['state']},{target:'sales.other',columns:['state']}]});
 assert.deepEqual(g.lines.map(l=>[l.field,l.a,l.b]),[['state','null','"OK"'],['state','old_fn(oldState)','new_fn(newState)']]);
 assert.deepEqual(g.before.functions,['old_fn']);assert.deepEqual(g.after.functions,['new_fn']);
 assert.deepEqual(g.related,[0]);
});
test('moved destinations are distinct, ingress excluded, observed-only effects stay visible',()=>{
 const side=topic=>({type:'kafka-produce',boundary:{topic},inputs:{Value:'record'}});
 const rows=[{category:'port',before:side('old'),after:side('new')},{category:'port',after:{type:'http-ingress',boundary:{path:'/ping'}}}];
 const events=[{key:'http POST /audit',id:'a',index:1,beforeCount:0,afterCount:1,before:{},after:{'/body/state':'"OK"'}}];
 const groups=summarize({rows,observations:{events}});
 assert.deepEqual(groups.map(g=>[g.target,g.lines[0].level]),[['new','Added'],['old','Removed'],['POST /audit','Observed']]);
 assert.equal(groups[2].lines[1].field,'body.state');
});
test('per-column lists distinguish two independent writers and SQL references across branches',()=>{
 const rows=['state','region'].map(c=>({category:'port',handler:'Orders.'+c,before:db('UPDATE sales.orders SET '+c+' = old_'+c+'(?)','value'),after:db('UPDATE sales.orders SET '+c+' = new_'+c+'(?)','value')}));
 const [g]=summarize({rows,sqlContext:[{target:'sales.orders',columns:['state'],sql:'select state from sales.orders'}]});
 assert.deepEqual(g.queries.filter(q=>q.columns.includes('region')).map(q=>q.functions),[['old_region'],['new_region']]);
 assert.equal(g.queries.filter(q=>q.columns.includes('state')).length,4);
});
test('final flows show changed bound sources inside functions, excluding predicates, database reads and replay preimages',()=>{
 const make=(expr,guard)=>({...db('update sales.orders set state = sales.normalize(?) where id = ?', 'state','id'),sources:{state:{expression:expr}},frames:[{site:{guard}}]});
 const read=sql=>({...db(sql),type:'db-read'});
 const rows=[
  {category:'port',before:make('order.state','ready'),after:make('verified.state','enabled')},
  {category:'port',before:read('select state from sales.orders'),after:read('select id from sales.orders')},
  {category:'port',before:make('keep','ready'),after:make('keep','enabled')}
 ];
 const events=[{key:'table sales.orders',id:'case',index:1,beforeCount:1,afterCount:1,before:{'/before/amount':'100','/after/state':'null'},after:{'/before/amount':'200','/after/state':'"OK"'}}];
 const [g]=summarize({rows,observations:{events}});
 assert.equal(g.flows.length,2);
 assert.equal(g.flows[0].before,'null');
 assert.deepEqual(g.flows[1].after.map(s=>s.value),['verified.state','state','sales.normalize(state)']);
 assert(!g.flows.some(f=>f.field.includes('condition')||f.field.includes('amount')));
});
test('final outputs include Kafka keys, REST bodies and removed destinations without treating inbound ports as writes',()=>{
 const site=(type,inputs,boundary)=>({type,inputs,boundary});
 const rows=[
  {before:site('http-egress',{Body:'old'},{method:'POST',path:'/post'}),after:site('http-egress',{Body:'new'},{method:'POST',path:'/post'})},
  {before:site('kafka-produce',{Key:'a',Value:'same'},{topic:'out'}),after:site('kafka-produce',{Key:'b',Value:'same'},{topic:'out'})},
  {before:site('kafka-produce',{Value:'old'},{topic:'removed'})},
  {after:site('kafka-consume',{Value:'received'},{topic:'in'})}
 ].map(r=>({...r,category:'port'}));
 const groups=summarize({rows});
 assert.deepEqual(groups.map(g=>[g.target,g.flows.map(f=>f.field)]),[['out',['Key']],['removed',['Value']],['POST /post',['Body']]]);
 assert.equal(groups[1].flows[0].after,undefined);
});
test('older saved comparison fallback projects just one side and explicitly signals partial inventories',()=>{
 const [left,right]=require('../lib/semantic-effects').branches({snapshots:[{},{}],rows:[{category:'port',before:db('update t set state = 1'),after:db('update t set state = 2')}]});
 assert(left.partial&&right.partial);
 assert.equal(left.groups[0].flows[0].after[0].value,'1');
 assert.equal(right.groups[0].flows[0].after[0].value,'2');
});
test('multiple arguments feed the same SQL expression in parallel',()=>{
 const after=db('update foo set output = coalesce(?, ?)', 'state','fallback');
 const [g]=summarize({rows:[{category:'port',after}]});
 assert.deepEqual(g.flows[0].after.map(s=>s.value),['state, fallback','coalesce(state, fallback)']);
});
