const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-ov-test-'));
for (const k of Object.keys(process.env)) if(k.startsWith('DT_')) delete process.env[k];
Object.assign(process.env,{DT_HOME:home,DT_LOG:'quiet',DT_NO_DOCTOR:'1'});
fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{},qa:{}},scripts:{starters:false}}));
const O=require('../lib/service-overview'),links=require('../web/overview-links');
test.after(async()=>{await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});

test('inventory uses selected health snapshots and visible repositories without leaking host details',async()=>{
 const folder=path.join(home,'cache/dev');
 fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(folder,'consul.json'),JSON.stringify({syncedAt:'today',services:{
   api:{instances:[{status:'passing',host:'private-host'},{status:'critical'}]},
   old:{stale:true,instances:[{status:'passing'}]},missing:{instances:[]},
 }}));
 const data=await O.inventory('dev');
 assert.deepEqual(data.rows.map(r=>[r.service,r.health.status]),[['api','Degraded'],['missing','No instances'],['old','Stale']]);
 assert.equal(JSON.stringify(data).includes('private-host'),false);
 assert.deepEqual((await O.inventory('qa')).rows,[]);
 await assert.rejects(O.inventory('../dev'));
 assert.equal(O.health({instances:[{status:'critical'}]}).status,'Unhealthy');
 assert.equal(O.health().status,'Unknown');
});
test('opposite roles match exact resources and library sites do not become independent network peers',()=>{
 const site=(kind,target)=>({kind,target});
 const library=['kafka-produce','db-write','http-egress'].map((kind,i)=>({...site(kind,['orders','sales.orders','POST ledger/events'][i]),library:true,where:'Audit.java:'+i,repo:'LIB/common@abc'}));
 const rows=[
  {service:'checkout',sites:library},
  {service:'ledger',sites:[site('http-ingress','POST /events'),site('db-read','sales.orders'),site('kafka-consume','orders')]},
  {service:'other',sites:[site('http-ingress','POST /events'),site('kafka-consume','Orders'),site('db-read','test.orders')]},
  {repo:'LIB/common',sites:library.map(s=>({...s,library:false}))}
 ].map((r,id)=>({...r,id}));
 links(rows);links(rows);
 assert.deepEqual(rows[0].links.map(l=>l.kind),['Kafka','Postgres','REST']);
 assert.ok(rows[1].links.every(l=>l.peer.library&&l.direction==='in'));
 assert.equal(rows[2].links.length+rows[3].links.length,0);
});
test('ambiguous routes remain candidates, placeholders are never resolved by coincidence',()=>{
 const rows=[{id:0,sites:[{kind:'http-egress',target:'GET /orders/{id}'},{kind:'db-write',target:'unresolved'}]},
 {id:1,sites:[{kind:'http-ingress',target:'GET /orders/{orderId}'},{kind:'db-read',target:'unresolved'}]}];
 links(rows);assert.deepEqual(rows[0].links.map(l=>l.basis),['Route only']);
});
test('qualified table, database and cluster identity prevent cross-system links; REST service names disambiguate shared routes',()=>{
 const {port}=require('../lib/service-boundaries');
 const site=(type,boundary)=>port({type,boundary},'passport');
 const rows=[
  {id:0,sites:[site('db-write',{db:'billing',schema:'sales',table:'orders'}),site('kafka-produce',{cluster:'qa',topic:'events'}),site('http-egress',{target_service:'ledger',method:'POST',path:'/pay'})]},
  {id:1,service:'ledger',sites:[site('http-ingress',{method:'POST',path:'/pay'})]},
  {id:2,service:'payments',sites:[site('db-read',{db:'commerce',schema:'sales',table:'orders'}),site('kafka-consume',{cluster:'dev',topic:'events'}),site('http-ingress',{method:'POST',path:'/pay'})]}
 ];
 links(rows);
 assert.equal(rows[0].sites[0].target,'sales.orders');
 assert.deepEqual(rows[0].links.map(l=>l.other),[1]);
});
test('catalog honors restricted tool and environment grants',async()=>{
 const A=require('../lib/access');
 await A.run({multiUser:true,principalId:'reader',storyId:'limited',tools:['service_boundaries'],envs:['dev']},async()=>{
   const page=await O.inventory('dev');
   assert.deepEqual(page.rows,[]);
   assert.deepEqual(page.actions,['service_boundaries']);
   await assert.rejects(O.inventory('qa'));
 });
});
test('a paired investigation requires the exact source pin and waits for both path types',async t=>{
 const CI=require('../lib/codeindex'),T=require('../lib/tools'),investigation=require('../lib/change-investigate');
 const dir=path.join(home,'paired');
 fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,'A.java'),'class A { void start(){ end(); } void end(){} }');
 const repo='P/paired',sha='2'.repeat(40);
 const idx=CI.build(dir,repo,{project:'P',repo:'paired',sha});
 const calls=[];
 t.mock.method(T,'call',async(name,args)=>{
   calls.push(name);
   if(name==='semantic_index'){
     assert.equal(args.revisionKey,idx.revisionKey);
     return {state:'done',ready:true,revisionSet:'pin',analyses:[{sha,sourceDigest:idx.sourceDigest}]};
   }
   assert.equal(args.revisionSet,'pin');
   assert.equal(args.from.name,'start');assert.equal(args.to.name,'end');
   return {state:'done',results:args.mode==='dataflow'?[{analysisId:'a',kind:'data-flow',nodes:[{line:1,code:'end()'}]}]:[]};
 });
 const args={repos:repo,target:'start',sink:'end'};
 await assert.rejects(investigation.flow({...args,sha:'stale'}),/revision mismatch/);
 const result=await investigation.flow(args);
 assert.deepEqual(calls,['semantic_index','semantic_query','semantic_query']);
 assert.equal(result.paths.dataflow[0].analysis,'a');
 const R=require('../lib/results'),saved=R.load(R.referenceId(result.view));
 assert.equal(saved.view,'semantic-analysis');
 assert.equal(saved.data.results[0].kind,'data-flow');
 assert.equal(saved.data.results[0].nodes[0].code,'end()');
 assert.deepEqual(result.gaps,['Missing controlflow evidence']);
});

test('file discovery traces only a unique local call and exposes alternatives without guessing',async t=>{
 const CI=require('../lib/codeindex'),T=require('../lib/tools'),investigation=require('../lib/change-investigate');
 const dir=path.join(home,'localcalls'),repo='P/localcalls',sha='3'.repeat(40);
 fs.cpSync(path.join(__dirname,'fixtures/flow-repair/src'),dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'Many.java'),'class Many {\n void first(){}\n void second(){}\n void start(){ first(); second(); }\n}');
 const idx=CI.build(dir,repo,{project:'P',repo:'localcalls',sha});
 const args={repos:repo,joern:true};
 const ambiguous=await T.call('change_investigate',{...args,target:'Many.java'});
 assert.equal(ambiguous.state,'choose');
 assert.deepEqual(ambiguous.candidates.map(c=>c.sink).sort(),['first','second']);
 const missing=await T.call('change_investigate',{...args,target:'Gone.java'});
 assert.equal(missing.total,0);
 t.mock.method(T,'call',async(name,a)=>{
   if(name==='semantic_index')return {state:'done',ready:true,revisionSet:'pin',analyses:[{sha,sourceDigest:idx.sourceDigest}]};
   assert.equal(a.from.name,'importPayments');
   assert.equal(a.to.name,'post');
   return {state:'done',results:['Other.java','Batch.java'].map(file=>({kind:a.mode==='dataflow'?'data-flow':'control-flow',nodes:[{file}]}))};
 });
 const result=await investigation.flow({...args,target:'Batch.java'});
 assert.deepEqual(result.paths.controlflow.map(p=>p.nodes[0].file),['Batch.java']);
});

test('chat requests paired HTTP and Kafka paths with typed selectors and retains the boundary labels',async t=>{
 const CI=require('../lib/codeindex'),T=require('../lib/tools'),investigation=require('../lib/change-investigate');
 const dir=path.join(home,'transport'),repos='P/transport',sha='a'.repeat(40);
 fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,'App.java'),'class App {}');
 const index=CI.build(dir,repos,{project:'P',repo:'transport',sha});
 const selectors=[],transportEndpoints={from:[{portType:'http-ingress',boundary:{method:'POST',path:'/orders'}}],to:[{portType:'kafka-produce',boundary:{topic:'orders'}}]};
 t.mock.method(T,'call',async(name,args)=>{
   if(name==='semantic_index')return {state:'done',ready:true,revisionSet:'pin',analyses:[{sha,sourceDigest:index.sourceDigest}]};
   selectors.push([args.from,args.to]);
   return {state:'done',transportEndpoints,results:[]};
 });
 const result=await investigation.flow({repos,target:'POST /orders',sink:'kafka:orders'});
 const R=require('../lib/results');
 assert.deepEqual(result.transportEndpoints,transportEndpoints);
 assert.deepEqual(R.load(R.referenceId(result.view)).data.transportEndpoints,transportEndpoints);
 assert.deepEqual(selectors[0],[{kind:'http-ingress',method:'POST',route:'/orders'},{kind:'kafka-produce',topic:'orders'}]);
 assert.deepEqual(selectors[1],selectors[0]);
 await investigation.flow({repos,target:'kafka:order.created',sink:'GET /orders/{id}'});
 assert.deepEqual(selectors[2],[{kind:'kafka-consume',topic:'order.created'},{kind:'http-egress',method:'GET',route:'/orders/{id}'}]);
});
