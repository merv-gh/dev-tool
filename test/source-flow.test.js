const test=require('node:test'),assert=require('node:assert/strict');
const F=require('../web/source-flow');

test('ordered frames preserve repeated service visits, classes, revisions and adjacent transports',()=>{
  const a={service:'orders',repo:'P/orders',file:'one/Order.java',sha:'1'.repeat(40)};
  const topic={kind:'port',portType:'kafka-produce',boundary:{topic:'order.created'}};
  const groups=F.runs([a,a,{...a,file:'two/Order.java'},topic,topic,a,{...a,sha:'2'.repeat(40)},
    {portType:'http-egress',boundary:{method:'PUT',path:'/orders'}},{kind:'table',schema:'sales',name:'orders'}]);
  assert.deepEqual(groups.map(g=>g.kind),['Service','Kafka','Kafka','Service','Service','REST','Postgres']);
  assert.deepEqual(groups[0].classes.map(c=>[c.start,c.end]),[[0,1],[2,2]]);
  assert.equal(groups[6].label,'sales.orders');
  assert.equal(groups[5].label,'PUT /orders');
  assert.equal(groups[1].label,'order.created');
});

test('links stay pinned to the library SHA, line, index and story and never fall back to HEAD',()=>{
  const meta={bitbucketUrl:'https://git.example.test/bb',publicUrl:'https://tools.example.test',story:'story-7'};
  const n={repo:'P/libs',sha:'b'.repeat(40),revisionKey:'P/libs@lib',file:'A B/Foo#1.java',line:9};
  const [bb,dt]=F.links(n,meta);
  assert.equal(bb[1],'https://git.example.test/bb/projects/P/repos/libs/browse/A%20B/Foo%231.java?at='+n.sha+'#9');
  const params=new URLSearchParams(new URL(dt[1]).hash.split('?')[1]);
  assert.equal(params.get('story'),meta.story);
  assert.deepEqual(JSON.parse(params.get('args')),{repo:n.revisionKey,path:n.file,from:9,to:9});
  assert.equal(F.links({...n,workspace:'dirty'},meta).length,0);
  assert.equal(F.links({...n,sha:null,revisionKey:null,sourceUrl:'javascript:alert(1)'},meta).length,0);
  assert.equal(F.links({...n,sourceUrl:'https://git.example.test/exact'},meta)[0][1],'https://git.example.test/exact');
});

test('flow map follows control and calls through loops, keeps ingress and effects, excludes data-only shortcuts',()=>{
  const nodes=[{id:'a',ports:['in']},{id:'b'},{id:'c',ports:['out']},{id:'d',kind:'return'}];
  const edges=[['a','b','control'],['b','a','control'],['b','c','call'],['a','d','data']].map(([from,to,kind])=>({from,to,kind}));
  const ports=[{id:'in',portType:'http-ingress'},{id:'out',portType:'db-write'}];
  const routes=F.routes({nodes,edges,methods:[],ports},'a');
  assert.deepEqual(routes.map(p=>p.nodes.map(n=>n.id)),[['in','a','b','c','out']]);
});

test('deep control routes preserve depth across sequential states and terminate on a back edge',()=>{
  const nodes=Array.from({length:400},(_,i)=>({id:i,kind:i===399?'exit':'call',method:'m'+Math.floor(i/4)}));
  const edges=nodes.slice(1).map(n=>({from:n.id-1,to:n.id,kind:n.id%4?'control':'call'}));
  edges.push({from:398,to:0,kind:'call'});
  const [path]=F.routes({nodes,methods:[],entries:[0],edges},0);
  assert.deepEqual(path.nodes.map(n=>n.id),nodes.map(n=>n.id));
  assert.deepEqual(F.nesting(path),nodes.map(n=>Math.floor(n.id/4)));
  assert.deepEqual(F.nesting({kind:'data-flow',nodes:[{},{}]}),[null,null]);
  assert.deepEqual(F.nesting({kind:'call-reachability',nodes:[{},{},{},{}],
    edges:[{kind:'virtual-dispatch'},{kind:'kafka-transport'},{kind:'call'}]}),[0,1,0,1]);
});

test('multiple listener topics remain visible alternatives outside the numbered steps',()=>{
 const nodes=[{id:'a',kind:'entry',ports:['first','second']},{id:'b',kind:'call',ports:['out']}];
 const ports=['first','second'].map(id=>({id,portType:'kafka-consume',boundary:{topic:id}}));
 ports.push({id:'out',portType:'kafka-operation',boundary:{operation:'flush'}});
 const [route]=F.routes({nodes,ports,edges:[{from:'a',to:'b',kind:'control'}],methods:[]},'a');
 assert.deepEqual(route.entryAlternatives.map(p=>F.describe(p).label),['first','second']);
 assert.deepEqual(route.nodes.map(n=>n.id),['a','b','out']);
 assert.equal(route.label,'flush');
});
