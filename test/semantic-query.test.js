const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dt-semantic-query-'));process.env.DT_HOME=home;process.env.DT_STATE_BACKEND='legacy';process.env.DT_LOG='quiet';process.env.DT_RATE_PER_SEC='0';
for(const key of ['DT_CONFIG_DIR','DT_CACHE_DIR','DT_WORK_DIR','DT_PASSPORTS_DIR'])delete process.env[key];fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({envs:{dev:{}}}));
const Q=require('../lib/semantic-query'),A=require('../lib/access');let sequence=0;
const sha=c=>c.repeat(40),symbol=(id,name,fullName=name,extra={})=>({type:'symbol',id:String(id),kind:'method',name,fullName,signature:'void(int)',file:'src/App.java',line:Number(id),endLine:Number(id)+1,parameters:[{id:String(Number(id)+1000),index:1,name:'amount',type:'int'}],returnId:String(Number(id)+2000),...extra});
function analysis(repo,commit,records,extra={}){const id='analysis-'+(++sequence),dir=path.join(home,id);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'projection.jsonl'),[{type:'meta',protocol:'dt.semantic.projection/v1',version:1,overlays:['base','ossdataflow'],capabilities:{calls:true,dataFlow:true,controlFlow:true}},...records,{type:'summary',counts:{},truncated:false,gaps:[]}].map(JSON.stringify).join('\n')+'\n');return{id,repo,sha:commit,sourceDigest:'source-'+id,revisionKey:commit,dir,...extra};}
const call=(id,caller,target,methodFullName)=>({type:'call',id:String(id),caller:String(caller),name:'call',targets:target?[String(target)]:[],methodFullName,file:'src/App.java',line:1,code:'target(amount)',arguments:[{id:'999',index:1,code:'amount'}]});
function port(a,id,type,handler,boundary,extra={}){return{id,type,repo:a.repo,revision:a.sha,service:a.service||a.repo.split('/')[1],env:'dev',handler:{repo:a.repo,revision:a.sha,file:'src/App.java',line:Number(handler),signature:a._symbols?.[handler]||String(handler)},boundary,evidence:{origin:'manual',reason:'Reviewed exact fixture mapping',author:'test',status:'declared'},mappings:[],...extra};}
test.after(async()=>{await require('../lib/isolate').stop();await require('../lib/state-store').close();fs.rmSync(home,{recursive:true,force:true});});

test('SQLite projection search pages every symbol and binds cursor to immutable revisions',async()=>{
 const a=analysis('P/service',sha('a'),Array.from({length:87},(_,i)=>symbol(i+1,'method'+i,'App.method'+i)));let cursor,ids=[];
 do{const r=await Q.query({operation:'symbols',query:'method',limit:7,cursor},[a]);assert.equal(r.total,87);ids.push(...r.results.map(n=>n.id));cursor=r.nextCursor;}while(cursor);
 assert.equal(new Set(ids).size,87);assert.ok(fs.existsSync(path.join(a.dir,'navigation.sqlite')));
 const first=await Q.query({operation:'symbols',limit:1},[a]),b=analysis('P/service',sha('b'),[symbol(1,'different')]);await assert.rejects(Q.query({operation:'symbols',limit:1,cursor:first.nextCursor},[b]),/another immutable query/);
});

test('exact dependency SHA and full signature select one library version, with reverse callers',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'entry','App.entry:void(int)'),call(10,1,null,'Lib.validate:void(int)')]);
 const v1=analysis('P/lib',sha('b'),[symbol(2,'validate','Lib.validate:void(int)')]),v2=analysis('P/lib',sha('c'),[symbol(3,'validate','Lib.validate:void(int)')]);
 a.bindings=[{fromRepo:a.repo,fromSha:a.sha,toRepo:v1.repo,toSha:v1.sha,artifact:'validation',version:'1.0',evidence:'pom.xml:14 + exact passport library SHA'}];
 const r=await Q.query({operation:'callees',target:{name:'entry'}},[a,v1,v2]);assert.equal(r.results.length,1);assert.equal(r.results[0].node.sha,v1.sha);assert.equal(r.results[0].edge.kind,'exact-library-call');
 const reverse=await Q.query({operation:'callers',target:{repo:v1.repo,sha:v1.sha,name:'validate'}},[a,v1,v2]);assert.equal(reverse.results[0].node.repo,a.repo);
 a.bindings=[];assert.equal((await Q.query({operation:'callees',target:{name:'entry'}},[a,v1,v2])).results.length,0);
});

test('overloaded selections and CPG dispatch retain ambiguity rather than selecting the first method',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'entry','App.entry'),symbol(2,'save','Repo.save:void(int)'),symbol(3,'save','Repo.save:void(String)'),{...call(10,1,2),targets:['2','3']}]);
 const r=await Q.query({operation:'callees',target:{name:'entry'}},[a]);assert.equal(r.results.length,2);assert.ok(r.ambiguity.length);assert.ok(r.results.every(x=>x.edge.certainty==='ambiguous'));
 const selected=await Q.query({operation:'paths',from:{name:'entry'},to:{name:'save'},maxHops:4},[a]);assert.equal(selected.results.length,2);assert.equal(selected.proof.feasibility,'unknown');
});

test('Kafka-to-database paths use exact environment/cluster identity and retain boundary gaps',async()=>{
 const a=analysis('P/producer',sha('a'),[symbol(1,'entry','Producer.entry'),symbol(2,'publish','Producer.publish'),call(10,1,2)],{service:'producer',_symbols:{2:'Producer.publish'}}),b=analysis('P/consumer',sha('b'),[symbol(3,'consume','Consumer.consume'),symbol(4,'save','Consumer.save'),call(11,3,4)],{service:'consumer',_symbols:{3:'Consumer.consume',4:'Consumer.save'}});
 a.ports=[port(a,'produce','kafka-produce',2,{cluster:'events',topic:'orders'})];b.ports=[port(b,'consume','kafka-consume',3,{cluster:'events',topic:'orders'}),port(b,'write','db-write',4,{db:'orders-db',schema:'sales',table:'orders'})];
 const args={operation:'paths',from:{name:'entry'},to:{kind:'table',env:'dev',db:'orders-db',schema:'sales',name:'orders'},maxHops:20};
 const good=await Q.query(args,[a,b]);assert.equal(good.results.length,1);assert.ok(good.results[0].edges.some(e=>e.kind==='kafka-transport'));assert.equal(good.results[0].proof.feasibility,'unknown');assert.equal(good.results[0].kind,'data-dependency');
 b.ports[0].boundary.cluster='another-cluster';assert.equal((await Q.query(args,[a,b])).results.length,0);b.ports[0].boundary.cluster='events';b.ports[0].env='uat';assert.equal((await Q.query(args,[a,b])).results.length,0);
});

test('a shared table yields a data dependency, never an insert-to-scheduler trigger',async()=>{
 const a=analysis('P/writer',sha('a'),[symbol(1,'write','Writer.write')],{_symbols:{1:'Writer.write'}}),b=analysis('P/poller',sha('b'),[symbol(2,'poll','Poller.poll')],{_symbols:{2:'Poller.poll'}}),boundary={db:'db',schema:'sales',table:'orders'};
 a.ports=[port(a,'write','db-write',1,boundary)];b.ports=[port(b,'read','db-read',2,boundary),port(b,'timer','scheduled',2,{schedule:'0 * * * *',registration:'@Scheduled'})];
 const r=await Q.query({operation:'paths',from:{name:'write'},to:{name:'poll'},maxHops:12},[a,b]);assert.equal(r.results.length,1);assert.equal(r.results[0].kind,'data-dependency');assert.equal(r.results[0].proof.controlTrigger,false);assert.ok(!r.results[0].edges.some(e=>e.kind==='scheduled-trigger'));
});

test('HTTP boundary route names alone cannot join mismatched hosts or missing base paths',async()=>{
 const a=analysis('P/ui',sha('a'),[symbol(1,'load','UI.load')],{service:'ui',_symbols:{1:'UI.load'}}),b=analysis('P/api',sha('b'),[symbol(2,'orders','API.orders')],{service:'api',_symbols:{2:'API.orders'}});
 a.ports=[port(a,'fetch','http-egress',1,{host:'api.internal',target_service:'api',method:'GET',path:'/orders',base_path:''})];b.ports=[port(b,'http','http-ingress',2,{host:'other.internal',method:'GET',path:'/orders',base_path:''})];
 const args={operation:'paths',from:{name:'load'},to:{name:'orders'},maxHops:8};assert.equal((await Q.query(args,[a,b])).results.length,0);b.ports[0].boundary.host='api.internal';assert.equal((await Q.query(args,[a,b])).results.length,1);delete b.ports[0].boundary.base_path;assert.equal((await Q.query(args,[a,b])).results.length,0);
});

test('local dataflow invokes the named retained-CPG runtime; cross-CPG reachability is not flow proof',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'entry','App.entry'),symbol(2,'sink','App.sink')]);let called=0;
 const result=await Q.query({operation:'paths',mode:'dataflow',from:{name:'entry'},to:{name:'sink'}},[a],{runQuery:async(analysis,request)=>{called++;assert.equal(analysis.id,a.id);assert.deepEqual(request.fromNodeIds,['1001']);assert.deepEqual(request.toNodeIds,['2002']);return{records:[{type:'path',kind:'data-flow',nodes:[],proof:{status:'static-dataflow',feasibility:'unknown'}},{type:'summary',truncated:false,gaps:[]}],ms:5};}});
 assert.equal(called,1);assert.equal(result.results[0].kind,'data-flow');assert.equal(result.proof.feasibility,'unknown');
 const b=analysis('P/other',sha('b'),[symbol(3,'remote','Remote.sink')]);const unsupported=await Q.query({operation:'paths',mode:'dataflow',from:{name:'entry'},to:{name:'remote'}},[a,b],{runQuery:()=>{throw Error('must not execute');}});assert.equal(unsupported.results.length,0);assert.ok(unsupported.gaps.some(g=>g.kind==='dataflow-boundary'));
});

test('guard listings preserve declarations but never upgrade presence into every-path must_hold',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'entry','App.entry'),{type:'guard',id:'2',method:'1',expression:'amount > 0',file:'App.java',line:4,status:'must_hold'},{type:'guard',id:'3',method:'1',expression:'require(amount > 0)',file:'App.java',line:5,status:'declared'}]);
 const r=await Q.query({operation:'assertions',target:{name:'entry'}},[a]);assert.deepEqual(r.results.map(g=>g.status),['unknown','declared']);assert.equal(r.proof.status,'unknown');
});

test('generation-local node IDs do not create false revision comparison changes',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'same','App.same')]),b=analysis('P/service',sha('b'),[symbol(99,'same','App.same',{file:'src/App.java',line:1,endLine:2,parameters:[{id:'99999',index:1,name:'amount',type:'int'}]})]);
 const r=await Q.query({operation:'compare'},[a,b]);assert.equal(r.results.length,0);assert.equal(r.proof.status,'structural');
});

test('a partial projection is rejected instead of published as complete query evidence',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'entry')]);const f=path.join(a.dir,'projection.jsonl');fs.writeFileSync(f,fs.readFileSync(f,'utf8').split('\n').slice(0,-2).join('\n')+'\n');await assert.rejects(Q.query({operation:'symbols'},[a]),/final summary is missing/);
});

test('composite CPG nodes preserve service and library origins, paths and exact native evidence',async()=>{
 const service={repo:'P/service',sha:sha('a'),prefix:'service'},lib={repo:'P/lib',sha:sha('b'),prefix:'libraries/lib'};
 const a=analysis(service.repo,service.sha,[symbol(1,'entry','App.entry',{file:'service/src/App.java'}),symbol(2,'save','Lib.save',{file:'libraries/lib/src/Store.java'}),{...call(10,1,2),file:'service/src/App.java'},{...call(20,2,null,'<unknownFullName>'),name:'write',file:'libraries/lib/src/Store.java',line:8,arguments:[{id:'400',index:1,code:'amount'}]}],{sources:[service,lib],_symbols:{2:'Lib.save'}});
 a.ports=[port(a,'db-write','db-write',2,{db:'db',schema:'sales',table:'orders'},{repo:lib.repo,revision:lib.sha,handler:{repo:lib.repo,revision:lib.sha,file:'src/Store.java',line:2,signature:'Lib.save',call:{file:'src/Store.java',line:8,name:'write'}}})];
 const found=await Q.query({operation:'symbols'},[a]);assert.deepEqual(found.results.map(n=>[n.repo,n.sha,n.file]),[[lib.repo,lib.sha,'src/Store.java'],[service.repo,service.sha,'src/App.java']]);
 const edge=(await Q.query({operation:'callees',target:{repo:service.repo,name:'entry'}},[a])).results[0];assert.equal(edge.node.repo,lib.repo);assert.equal(edge.edge.kind,'call');assert.equal(edge.edge.evidence.file,'src/App.java');assert.equal(edge.edge.evidence.repo,service.repo);
 const ports=await Q.query({operation:'ports'},[a]);assert.equal(ports.results[0].handlerCandidates.length,1);assert.equal(ports.results[0].callId,'20');
 const deep=await Q.query({operation:'paths',mode:'dataflow',from:{repo:service.repo,name:'entry'},to:{repo:lib.repo,sha:lib.sha,kind:'call',name:'write',file:'src/Store.java',line:8}},[a],{runQuery:async(_,r)=>{assert.deepEqual(r.toNodeIds,['400']);return{records:[{type:'path',kind:'data-flow',nodes:[{nodeId:'400',file:'libraries/lib/src/Store.java',line:8}],proof:{status:'static-dataflow'}}]};}});
 assert.equal(deep.results[0].nodes[0].repo,lib.repo);assert.equal(deep.results[0].nodes[0].file,'src/Store.java');assert.equal(deep.results[0].nodes[0].sha,lib.sha);
});

test('approximate library bindings never become exact cross-repository call edges',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'entry','App.entry'),call(10,1,null,'Lib.save')]),b=analysis('P/lib',sha('b'),[symbol(2,'save','Lib.save')]);
 a.bindings=[{fromRepo:a.repo,fromSha:a.sha,toRepo:b.repo,toSha:b.sha,artifact:'lib',version:'main',exact:false,evidence:'approximate'}];
 const r=await Q.query({operation:'callees',target:{name:'entry'}},[a,b]);assert.equal(r.results.length,0);assert.ok(r.gaps.some(g=>g.kind==='unresolved-call'));
});

function composedFixtures(){
 const a=analysis('P/producer',sha('a'),[symbol(1,'entry','Producer.entry'),symbol(2,'publish','Producer.publish'),call(10,1,2),{...call(20,2,null,'Kafka.send'),name:'send',line:20,column:1}],{service:'producer',_symbols:{2:'Producer.publish'}});
 const b=analysis('P/consumer',sha('b'),[symbol(3,'consume','Consumer.consume'),symbol(4,'save','Consumer.save'),call(11,3,4),{...call(21,4,null,'Storage.execute'),name:'execute',line:21,column:3,arguments:[{id:'998',index:1,code:'amount'}]},{type:'guard',id:'guard',method:'3',expression:'amount > 0',file:'src/App.java',line:6,status:'unknown'}],{service:'consumer',_symbols:{3:'Consumer.consume',4:'Consumer.save'}});
 const transport={cluster:'events',topic:'orders',schema:'Order',schema_version:'1'};
 a.ports=[port(a,'produce','kafka-produce',2,transport,{handler:{repo:a.repo,revision:a.sha,file:'src/App.java',line:2,signature:'Producer.publish',call:{file:'src/App.java',line:20,column:1,name:'send'}},mappings:[{from:'argument:1.amount',to:'payload.amount'}]})];
 b.ports=[port(b,'consume','kafka-consume',3,transport,{mappings:[{from:'payload.amount',to:'parameter:amount'}]}),port(b,'write','db-write',4,{db:'orders-db',schema:'sales',table:'orders'},{handler:{repo:b.repo,revision:b.sha,file:'src/App.java',line:4,signature:'Consumer.save',call:{file:'src/App.java',line:21,column:3,name:'execute'}},mappings:[{from:'argument:1.amount',to:'sales.orders.amount'}]})];
 return{a,b,args:{operation:'paths',mode:'dataflow',from:{repo:a.repo,name:'entry'},to:{kind:'table',env:'dev',db:'orders-db',schema:'sales',name:'orders'},maxHops:20}};
}
const proven=async(_,request)=>({records:[{type:'path',kind:'data-flow',nodes:request.fromNodeIds.concat(request.toNodeIds).map(nodeId=>({nodeId})),proof:{status:'static-dataflow',feasibility:'unknown'}},{type:'summary',truncated:false,gaps:[]}],ms:2});

test('distributed lineage composes independently checked CPG slices through explicit field mappings',async()=>{
 const {a,b,args}=composedFixtures(),requests=[];
 const result=await Q.query(args,[a,b],{runQuery:async(a,r)=>{requests.push([a.id,r]);return proven(a,r);}});
 assert.equal(requests.length,2);assert.deepEqual(requests[0][1].fromNodeIds,['1001']);assert.deepEqual(requests[0][1].toNodeIds,['999']);assert.deepEqual(requests[1][1].fromNodeIds,['1003']);assert.deepEqual(requests[1][1].toNodeIds,['998']);
 const p=result.results[0];assert.equal(p.proof.status,'composed-static-lineage');assert.equal(p.kind,'composed-data-lineage');assert.ok(p.segments.every(s=>s.status==='static-dataflow'&&s.paths.length));assert.ok(p.boundaries.every(b=>b.status==='declared'));assert.equal(p.proof.feasibility,'unknown');assert.equal(p.proof.runtime,'unknown');assert.equal(p.conditions[0].status,'unknown');assert.equal(p.proof.controlTrigger,false);assert.ok(!result.gaps.some(g=>g.kind==='dataflow-boundary'));
});

test('distributed lineage retains path and local evidence when mappings, schema version or local flow are missing',async()=>{
 const {a,b,args}=composedFixtures();b.ports[0].mappings=[];
 const missing=await Q.query(args,[a,b],{runQuery:proven});assert.equal(missing.results.length,1);assert.equal(missing.results[0].proof.status,'partial-lineage');assert.ok(missing.results[0].gaps.some(g=>g.kind==='boundary-field-mapping'));
 b.ports[0].mappings=[{from:'payload.amount',to:'parameter:amount'}];delete a.ports[0].boundary.schema_version;delete b.ports[0].boundary.schema_version;
 const schema=await Q.query(args,[a,b],{runQuery:proven});assert.equal(schema.results[0].proof.status,'partial-lineage');assert.ok(schema.results[0].gaps.some(g=>g.kind==='transport-schema'));
 a.ports[0].boundary.schema_version=b.ports[0].boundary.schema_version='1';
 const noflow=await Q.query(args,[a,b],{runQuery:async()=>({records:[{type:'summary',truncated:false}]})});assert.equal(noflow.results[0].proof.status,'partial-lineage');assert.ok(noflow.results[0].gaps.some(g=>g.kind==='local-dataflow-gap'));
});

test('lineage exposes alternative Kafka producers without claiming a unique origin',async()=>{
 const {a,b,args}=composedFixtures(),c=analysis('P/other-producer',sha('c'),[symbol(5,'publish','Other.publish')],{_symbols:{5:'Other.publish'}});
 c.ports=[port(c,'produce','kafka-produce',5,{...a.ports[0].boundary},{mappings:[{from:'other.amount',to:'payload.amount'}]})];
 const result=await Q.query(args,[a,b,c],{runQuery:proven}),boundary=result.results[0].boundaries.find(b=>b.kind==='kafka-transport');assert.equal(boundary.alternatives.length,1);assert.equal(boundary.originUniqueness,'unknown');assert.ok(result.ambiguity.some(a=>a.reason?.includes('other possible producers')));
});

test('exact call location includes column and declaring method, and unknown env stays unknown',async()=>{
 const {a,b,args}=composedFixtures();
 const file=path.join(a.dir,'projection.jsonl'),lines=fs.readFileSync(file,'utf8').trimEnd().split('\n');lines.splice(-1,0,JSON.stringify({...call(22,2,null,'Kafka.send'),name:'send',line:20,column:9}));fs.writeFileSync(file,lines.join('\n')+'\n');
 const ports=await Q.query({operation:'ports'},[a]);assert.equal(ports.results[0].callId,'20');
 a.ports[0].env=null;const result=await Q.query(args,[a,b],{runQuery:proven});assert.equal(result.results.length,0);
});

test('revision comparison includes changed guards, call sites and effective typed ports without native-ID noise',async()=>{
 const old=analysis('P/service',sha('a'),[symbol(1,'entry','App.entry'),{...call(10,1,null,'Store.save'),line:5,code:'save(amount)'},{type:'guard',id:'11',method:'1',expression:'amount > 0',kind:'IF',file:'src/App.java',line:3}]);
 const next=analysis('P/service',sha('b'),[symbol(99,'entry','App.entry',{line:1,endLine:2}),{...call(100,99,null,'Store.save'),line:5,code:'save(normalize(amount))'},{type:'guard',id:'101',method:'99',expression:'amount >= 0',kind:'IF',file:'src/App.java',line:3}]);
 for(const a of [old,next])a.ports=[port(a,'event','kafka-produce',a===old?1:99,{cluster:'events',topic:a===old?'old':'new'},{handler:{repo:a.repo,revision:a.sha,file:'src/App.java',line:1,signature:'App.entry'}})];
 const r=await Q.query({operation:'compare'},[old,next]);assert.deepEqual(r.results.map(x=>x.category).sort(),['call','effective-port','guard']);assert.ok(r.results.every(x=>x.change==='changed'));assert.equal(r.proof.status,'structural');
});

test('repository-only analyses discover all exact passport deployments without merging their ports',async()=>{
 const P=require('../lib/passport'),O=require('../lib/passport/overrides'),oldList=P.list,oldPorts=O.ports,a=analysis('P/web',sha('a'),[symbol(1,'load','Web.load')]);
 P.list=()=>[{service:'site-dev',repo:a.repo,sha:a.sha,env:'dev'},{service:'site-uat',repo:a.repo,sha:a.sha,env:'uat'},{service:'wrong-version',repo:a.repo,sha:sha('b'),env:'dev'}];
 const calls=[];O.ports=args=>{calls.push(args);return{identity:{service:args.service,env:args.env},revision:'overlay-'+args.service,ports:[port(a,'same-id','http-egress',1,{host:'api.internal',method:'GET',path:'/orders',base_path:''},{service:args.service,env:args.env,handler:{repo:a.repo,revision:a.sha,file:'src/App.java',line:1,signature:'Web.load'}})],gaps:[]};};
 try{const r=await Q.query({operation:'ports'},[a]);assert.equal(calls.length,2);assert.deepEqual(r.results.map(p=>p.env),['dev','uat']);assert.equal(new Set(r.results.map(p=>p.id)).size,2);assert.ok(r.gaps.some(g=>g.kind==='multiple-deployments'));calls.length=0;const scoped=await Q.query({operation:'ports',env:'dev'},[a]);assert.equal(scoped.results.length,1);assert.equal(calls[0].service,'site-dev');}finally{P.list=oldList;O.ports=oldPorts;}
});

test('navigation cursors are invalidated by effective port overlay changes',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'one'),symbol(2,'two')]);a.ports=[];
 const first=await Q.query({operation:'symbols',limit:1},[a]);a.overlayRevision='changed';await assert.rejects(Q.query({operation:'symbols',limit:1,cursor:first.nextCursor},[a]),/another immutable query/);
});

test('unresolved overload identities remain distinct and incomplete handlers do not guess candidates',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'save','Store.save:<unresolvedSignature>(1)'),symbol(2,'save','Store.save:<unresolvedSignature>(1)',{signature:'void(String)'})]);
 a.ports=[{id:'incomplete',type:'db-write',env:'dev',boundary:{db:'db',schema:'s',table:'t'},handler:{file:'src/App.java'},evidence:{origin:'manual'}}];
 const r=await Q.query({operation:'symbols'},[a]);assert.equal(new Set(r.results.map(n=>n.id)).size,2);const selected=await Q.query({operation:'callees',target:{id:r.results[0].id}},[a]);assert.equal(selected.ambiguity.length,0);
 const ports=await Q.query({operation:'ports'},[a]);assert.deepEqual(ports.results[0].handlerCandidates,[]);assert.equal(ports.results[0].callId,null);assert.ok(ports.gaps.some(g=>g.kind==='port-handler'));
});

test('qualified signature candidates are distinguished from native CPG CALL edges',async()=>{
 const a=analysis('P/service',sha('a'),[symbol(1,'entry','App.entry'),symbol(2,'save','Store.save:void(int)'),call(10,1,null,'Store.save:void(int)')]);
 const result=await Q.query({operation:'callees',target:{name:'entry'}},[a]);assert.equal(result.results[0].edge.kind,'signature-call');assert.equal(result.results[0].edge.certainty,'candidate');assert.equal(result.results[0].edge.evidence.resolution,'exact-signature-candidate');
});

test('abstract handler declarations, conflicting beans, and invalid values have distinct resolutions',async()=>{
 const type=(id,name,parents=[])=>({type:'type',id:String(id),file:'src/App.java',name,fullName:name,inherits:parents});
 const records=[type(10,'Handler'),type(11,'Orders',['Handler']),symbol(1,'process','Handler.process:void(int)',{owner:'Handler',abstract:true}),
   symbol(2,'process','Orders.process:void(int)',{owner:'Orders'}),{...call(20,2,null,'Db.save:void(int)'),name:'save'}];
 const a=analysis('P/orders',sha('a'),records);
 const query={operation:'slice',mode:'dataflow',from:{kind:'method',name:'process',parameter:'amount'},to:{kind:'call',name:'save',argument:1}};
 let sent;
 const runQuery=async(a,request)=>{sent=request;return{records:[{type:'summary',truncated:false,gaps:[]}]};};
 await Q.query(query,[a],{runQuery});
 assert.deepEqual(sent.fromNodeIds,['1002']);
 assert.deepEqual(sent.toNodeIds,['999']);
 sent=null;
 const invalid=await Q.query({...query,to:{...query.to,argument:3}},[a],{runQuery});
 assert.equal(sent,null);
 assert.ok(invalid.gaps.some(g=>g.kind==='endpoint-value-unavailable'&&g.detail.includes('save')));
 assert.ok(!invalid.gaps.some(g=>g.kind==='dataflow-boundary'));
 const b=analysis('P/orders',sha('b'),[...records,type(12,'Refunds',['Handler']),symbol(3,'process','Refunds.process:void(int)',{owner:'Refunds'})]);
 const ambiguous=await Q.query(query,[b],{runQuery});
 assert.equal(sent,null);
 assert.ok(ambiguous.gaps.some(g=>g.kind==='endpoint-ambiguous'));
 assert.ok(!ambiguous.gaps.some(g=>['dataflow-boundary','endpoint-value-unavailable'].includes(g.kind)));
 await Q.query({...query,from:{...query.from,signature:'Refunds.process:void(int)'}},[b],{runQuery});
 assert.deepEqual(sent.fromNodeIds,['1003']);
});

test('repository proxies retain SQL candidates without inventing dispatch or runtime dataflow',async()=>{
 const facts=[],R=require('../lib/semantic-repository');
 R.collect(facts,'src/Orders.java',`package p;
interface Orders extends JpaRepository<Order, Long> {
 @Query(value="update sales.orders set status = :status", nativeQuery=true)
 int findAndSet(String status);
 Order findByStatus(String status);
 @Query(UNKNOWN)
 Order findCustom(String status);
}`);
 R.collect(facts,'src/Order.java',`package p;
@Entity
@Table(name="orders", schema="sales")
class Order {}`);
 const records=[symbol(1,'begin','p.App.begin')];
 for(const [id,name] of [[4,'findAndSet'],[5,'findByStatus'],[7,'findCustom'],[8,'save'],[9,'findOther']]){
   const owner=id===9?'p.Other':'p.Orders',full=owner+'.'+name+':void(int)';
   if(id!==8)records.push(symbol(id,name,full,{file:'src/Orders.java',owner,abstract:true}));
   records.push({...call(id+20,1,id===8?null:id,full),name,dispatch:'DYNAMIC_DISPATCH'});
 }
 const a=analysis('P/orders',sha('a'),records);
 fs.writeFileSync(path.join(a.dir,'repositories.json'),JSON.stringify(facts));
 const ports=await Q.query({operation:'ports'},[a]);
 assert.deepEqual(ports.results.map(p=>[p.evidence.method,p.portType,p.boundary.schema,p.boundary.table]).sort(),[
   ['findAndSet','db-write','sales','orders'],['findByStatus','db-read','sales','orders'],['save','db-write','sales','orders']]);
 const from={name:'begin'};
 const trace=await Q.query({operation:'paths',mode:'dataflow',from,to:{kind:'call',name:'findAndSet'}},[a]);
 assert.equal(trace.repositoryEffects[0].evidence.sql,'update sales.orders set status = :status');
 assert.equal(trace.repositoryEffects[0].certainty,'candidate');
 assert.equal(trace.results.length,0);
 const routes=await Q.query({operation:'paths',from,to:{kind:'db-read',schema:'sales',name:'orders'}},[a]);
 assert.equal(routes.results[0].edges.at(-1).kind,'repository-access');
 assert.deepEqual(routes.gaps.filter(g=>g.kind==='unresolved-dispatch').map(g=>g.name).sort(),['findCustom','findOther']);
});

test('composite CPG keeps JPQL in a library, entity in a second library and CPG argument at the caller',async()=>{
 const R=require('../lib/semantic-repository'),facts=[];
 R.collect(facts,'repos/lib/Orders.java',`package p;
import model.Order;
interface Orders extends JpaRepository<Order, Long> {
 @Modifying
 @Query("""
    update Order o set o.state=:state where o.id=:id
    """)
 int change(String state, Long id);
}`);
 R.collect(facts,'repos/model/Order.java',`package model;
@Entity
@Table(name="orders",schema="sales")
class Order {}`);
 const full='p.Orders.change:int(java.lang.String,long)';
 const a=analysis('P/service',sha('a'),[
   symbol(1,'begin','p.App.begin',{file:'repos/app/App.java'}),
   symbol(2,'change',full,{file:'repos/lib/Orders.java',line:8,abstract:true,owner:'p.Orders'}),
   {...call(3,1,2,full),file:'repos/app/App.java',name:'change',dispatch:'DYNAMIC_DISPATCH',arguments:[{index:1,id:'10'},{index:2,id:'11'}]}
 ],{sources:['app','lib','model'].map((name,i)=>({prefix:'repos/'+name,repo:'P/'+name,sha:sha('abc'[i])}))});
 fs.writeFileSync(path.join(a.dir,'repositories.json'),JSON.stringify(facts));
 let request;
 const result=await Q.query({operation:'paths',mode:'dataflow',from:{name:'begin'},to:{kind:'db-write',schema:'sales',name:'orders',argument:2}},[a],{runQuery:async(_,q)=>{request=q;return {records:[{type:'summary',gaps:[]}]};}});
 assert.deepEqual(request.toNodeIds,['11']);
 assert.equal(result.results.length,0);
 const e=result.repositoryEffects[0].evidence;
 assert.equal(e.repo,'P/lib');assert.equal(e.file,'Orders.java');
 assert.equal(e.mapping.repo,'P/model');assert.equal(e.mapping.sha,sha('c'));
 assert.equal(e.origin,'declared-query');
 assert.match(e.sql,/update Order o/);
 assert.equal(e.runtime,'unverified');
});

test('HTTP controller → library KafkaTemplate and KafkaListener → HTTP retain exact call sites and isolate alternatives',async()=>{
 const facts=[],transport=require('../lib/semantic-transport');
 const app='repos/app/App.java',lib='repos/lib/Publisher.java';
 transport.collect(facts,app,`package p;
@RestController
@RequestMapping("/api")
class App {
 @PostMapping("/orders")
 public void submit(String body) { publisher.publish(body); }
}`);
 transport.collect(facts,lib,`package common;
class Publisher {
 private final KafkaTemplate<String, String> events;
 private final RestTemplate client;
 void publish(String body) {
   events.send("orders", body);
   events.sendDefault(body);
   events.flush();
 }
 @KafkaListener(topics={"orders","retry"},groupId="sales")
 public void consume(String key, String body) { client.postForEntity("/audit", body, String.class); }
 @KafkaListener(topics="\${topic}")
 void another(String event) {}
}`);
 const method=(id,name,owner,file,line,extra)=>symbol(id,name,owner+'.'+name,{owner,file,line,...extra});
 const site=(id,caller,line,recv,name,args,full='<unresolvedNamespace>')=>({
   ...call(id,caller,null,full+'.'+name+':void()'),name,file:lib,line,code:recv+'.'+name+'('+args.join(',')+')',
   arguments:[recv,...args].map((code,index)=>({index,code,id:id+'-'+index}))});
 const a=analysis('P/orders',sha('a'),[
   method(1,'submit','p.App',app,6),method(2,'publish','common.Publisher',lib,5),
   method(3,'consume','common.Publisher',lib,11,{parameters:[{id:'key',index:1,name:'key'},{id:'body',index:2,name:'body'}]}),
   method(4,'another','common.Publisher',lib,13),
   {...call(20,1,2,'common.Publisher.publish'),file:app,name:'publish',line:6},
   site(21,2,6,'events','send',['"orders"','body'],'org.springframework.kafka.core.KafkaTemplate'),
   site(22,2,7,'events','sendDefault',['body']),site(23,2,8,'events','flush',[]),
   site(24,3,11,'client','postForEntity',['"/audit"','body','String.class']),
   site(25,2,6,'other','send',['"unrelated"','body'],'other.Client'),
   {type:'port',id:'native',portType:'kafka-produce',call:'21',method:'2',file:lib,line:6},
   {type:'port',id:'consume',portType:'kafka-consume',method:'3',file:lib,line:11,code:'@KafkaListener(topics={"orders","retry"})'}
 ],{sources:[{repo:'P/orders',prefix:'repos/app',sha:sha('a')},{repo:'P/common',prefix:'repos/lib',sha:sha('b')}]});
 fs.writeFileSync(path.join(a.dir,'transports.json'),JSON.stringify(facts));
 const ports=(await Q.query({operation:'ports'},[a])).results;
 assert.deepEqual(ports.map(p=>p.portType).sort(),['http-egress','http-ingress','kafka-consume','kafka-consume','kafka-consume','kafka-operation','kafka-produce','kafka-produce']);
 assert.equal(ports.find(p=>p.callId==='22').boundary.defaultTopic,true);
 assert.equal(ports.find(p=>p.callId==='23').boundary.operation,'flush');
 assert.equal(ports.find(p=>p.handlerName==='another').boundary.topic,undefined);
 const from={kind:'http-ingress',method:'POST',route:'/api/orders'},to={kind:'kafka-produce',topic:'orders',argument:2};
 const paths=await Q.query({operation:'paths',from,to},[a]);
 assert.deepEqual(paths.results[0].nodes.map(n=>n.portType||n.name),['http-ingress','submit','publish','kafka-produce']);
 assert.equal(paths.results[0].nodes.at(-1).repo,'P/common');
 assert.equal(paths.results[0].nodes.at(-1).file,'Publisher.java');
 assert.ok(paths.gaps.some(g=>g.kind==='unresolved-call'&&g.line===6));
 assert.ok(!paths.gaps.some(g=>g.kind==='unresolved-call'&&g.line===7));
 const queries=[],runQuery=async(_,q)=>{queries.push(q);return {records:[{type:'path',kind:'data-flow',nodes:[{file:lib,nodeId:'21-2',code:'body'}]},{type:'summary',gaps:[]}]};};
 const flow=await Q.query({operation:'paths',mode:'dataflow',from,to},[a],{runQuery});
 assert.deepEqual(queries[0].toNodeIds,['21-2']);
 assert.equal(flow.transportEndpoints.from[0].boundary.path,'/api/orders');
 assert.equal(flow.transportEndpoints.to[0].boundary.topic,'orders');
 const consume={kind:'kafka-consume',topic:'retry',parameter:'body'},http={kind:'http-egress',route:'/audit',argument:2};
 const outbound=await Q.query({operation:'paths',mode:'dataflow',from:consume,to:http},[a],{runQuery});
 assert.deepEqual(queries[1].fromNodeIds,['body']);
 assert.equal(outbound.transportEndpoints.to[0].boundary.method,'POST');
 assert.equal((await Q.query({operation:'paths',from,to:http},[a])).results.length,0,'no inferred cluster join');
});

test('older retained exports recover literal listener topics and typed template calls without a checkout',async()=>{
 const a=analysis('P/old',sha('e'),[
   symbol(1,'listen','Listener.listen'),
   {type:'port',portType:'kafka-consume',id:'in',method:'1',file:'src/App.java',line:1,code:'@KafkaListener(topics="inbox")'},
   {...call(2,1,null,'org.springframework.kafka.core.KafkaTemplate.sendDefault:void(Object)'),name:'sendDefault'},
   {...call(3,1,null,'org.springframework.kafka.core.KafkaTemplate.send:void(Object)'),name:'send',arguments:[{index:1,id:'33',code:'new ProducerRecord<>("outbox", body)'}]}
 ]);
 const r=await Q.query({operation:'paths',from:{kind:'kafka-consume',topic:'inbox'},to:{kind:'kafka-produce',topic:'outbox'}},[a]);
 assert.equal(r.results.length,1);
 assert.equal(r.results[0].nodes.at(-1).callId,'3');
 const byName=await Q.query({operation:'paths',from:{kind:'method',name:'listen'},to:{kind:'call',name:'sendDefault'}},[a]);
 assert.equal(byName.transportEndpoints.from[0].boundary.topic,'inbox');
 assert.equal(byName.transportEndpoints.to[0].boundary.defaultTopic,true);
});

test('snapshot comparison scans beyond the first page, ignores line shifts and compares resolved topics and method bodies',async()=>{
 const build=(commit,shift)=>analysis('P/checkout',sha(commit),[
  symbol(1,'checkout','Checkout.checkout',{line:1+shift,bodyDigest:'body-'+commit}),
  ...Array.from({length:210},(_,i)=>({type:'port',id:String(i),method:'1',portType:'kafka-produce',file:'src/App.java',line:10+i+shift,boundary:{topic:commit+i}})),
  {...call(600,1,null,'Client.audit'),line:101+shift},
  {type:'guard',id:'601',method:'1',kind:'condition',file:'src/App.java',expression:'amount > 0',line:104+shift}
 ]);
 const left=build('a',0),right=build('b',14);
 const diff=await Q.query({operation:'snapshot'},[left,right]);
 assert.equal(diff.total,211);
 assert.equal(diff.changes.changed,211);
 assert.equal(diff.rows.length,200);
 assert.equal(diff.rows[0].before.boundary.topic,'a0');
 const last=await Q.query({operation:'snapshot',offset:diff.nextOffset},[left,right]);
 assert.equal(last.rows.length,11);assert.equal(last.nextOffset,null);
 assert.equal(last.rows.at(-1).after.bodyDigest,'body-b');
 const same=await Q.query({operation:'snapshot'},[left,left]);
 assert.equal(same.total,0);
});

test('change map matches inserted sends and traces unchanged JDBC writes to changed upstream guards',async()=>{
 const build=(commit,added)=>analysis('P/check',sha(commit),[
  symbol(1,'submit','Controller.submit'),symbol(2,'save','Library.save'),call(8,1,2,'Library.save'),
  {type:'guard',method:'1',id:'7',expression:added?'n >= 0':'n > 0',file:'src/App.java',line:9},
  {...call(9,2,null,'JdbcTemplate.update'),name:'update',arguments:[{index:1,code:'"update sales.orders set n = ?"'},{index:2,code:'n'}]},
  {type:'port',portType:'db-write',call:'9',method:'2',id:'jdbc',file:'src/App.java',line:21},
  ...[...(added?['audit']:[]),'out'].flatMap((topic,i)=>[
   {...call(20+i,2,null,'KafkaTemplate.send'),name:'send',code:'send("'+topic+'", value)',arguments:[{index:1,code:'"'+topic+'"'},{index:2,code:'value'}]},
   {type:'port',portType:'kafka-produce',call:String(20+i),method:'2',id:topic,file:'src/App.java',line:15+i}])
 ]);
 const diff=await Q.query({operation:'snapshot'},[build('a',false),build('b',true)]);
 const ports=diff.rows.filter(r=>r.category==='port');
 assert.equal(ports[0].after.boundary.topic,'audit');assert.equal(ports[0].after.inputs.Value,'value');
 const db=diff.impacted.find(r=>r.after.type==='db-write');
 assert.equal(db.after.sql,'update sales.orders set n = ?');
 assert.equal(db.after.boundary.table,'sales.orders');
 assert.equal(db.after.frames[0].site.guard,'n >= 0');
 assert.equal(db.before.frames[0].site.line,9);
});

test('effect pairing reports reordered writes even when their calls are identical across revisions',async()=>{
 const make=(commit,topics)=>analysis('P/check',sha(commit),[symbol(1,'emit','Publisher.emit'),
   ...topics.map((topic,i)=>({type:'port',id:String(i),method:'1',file:'src/App.java',line:i+2,portType:'kafka-produce',boundary:{topic}}))]);
 const d=await Q.query({operation:'snapshot'},[make('a',['begin','end']),make('b',['end','begin'])]);
 assert.equal(d.changes.changed,2);
 assert.equal(d.rows[0].before.sourceOrder,1);
 assert.equal(d.rows[0].after.sourceOrder,2);
 assert.equal(d.rows[0].after.boundary.topic,'begin');
});

test('retained assignments distinguish changes to an unchanged SQL binding and preserve matching readers',async()=>{
 const build=(commit,logic)=>analysis('P/check',sha(commit),[
  symbol(1,'save','Library.save'),symbol(2,'read','Library.read'),
  {type:'fact',id:'4',method:'1',file:'src/App.java',line:5,kind:'transformation',expression:'String state = '+logic},
  {...call(9,1,null,'JdbcTemplate.update'),line:8,name:'update',arguments:[{index:1,code:'"update sales.orders set state = ?"'},{index:2,code:'state'}]},
  {type:'port',portType:'db-write',call:'9',method:'1',id:'jdbc',file:'src/App.java',line:8},
  {...call(10,2,null,'JdbcTemplate.query'),line:19,name:'query',arguments:[{index:1,code:'"select state from sales.orders"'}]},
  {type:'port',portType:'db-read',call:'10',method:'2',id:'read',file:'src/App.java',line:19}
 ]);
 const diff=await Q.query({operation:'snapshot'},[build('a','oldState(order)'),build('b','newState(order)')]);
 const [g]=require('../lib/semantic-effects').summarize(diff);
 assert.equal(g.lines[0].field,'state · assignment');assert.equal(g.lines[0].a,'oldState(order)');assert.equal(g.lines[0].b,'newState(order)');
 assert.equal(g.lines[0].level,'Possible');
 assert.ok(g.related.some(i=>diff.sqlContext[i].handler==='Library.read'));
});

test('one retained caller supplies the changed argument to a library method with SQL in a local variable',async()=>{
 const build=(commit,value)=>analysis('P/check',sha(commit),[
  symbol(1,'route','Order.route'),symbol(2,'set','Lib.set'),
  {...call(3,1,2,'Lib.set'),arguments:[{index:1,code:value}],code:'set('+value+')'},
  {type:'fact',id:'4',method:'2',file:'src/App.java',line:5,kind:'transformation',expression:'String sql = "update sales.orders set total = ?"'},
  {...call(9,2,null,'JdbcTemplate.update'),line:8,name:'update',arguments:[{index:1,code:'sql'},{index:2,code:'amount'}]},
  {type:'port',portType:'db-write',call:'9',method:'2',id:'jdbc',file:'src/App.java',line:8}
 ]);
 const diff=await Q.query({operation:'snapshot'},[build('a','price'),build('b','priceWithTax')]);
 const [g]=require('../lib/semantic-effects').summarize(diff);
 assert.equal(g.target,'sales.orders');assert.equal(g.lines[0].field,'total · caller input');
 assert.equal(g.lines[0].a,'price');assert.equal(g.lines[0].b,'priceWithTax');
});

test('both branch inventories retain unchanged sites and read their conditions independently of the diff',async()=>{
 const build=(commit,condition)=>analysis('P/check',sha(commit),[
  symbol(1,'save','Order.save'),
  {type:'guard',id:'4',method:'1',file:'src/App.java',line:5,kind:'IF',expression:condition},
  {type:'port',portType:'kafka-produce',method:'1',id:'p',file:'src/App.java',line:8,boundary:{topic:'stable'}}
 ]);
 const a=build('a','oldReady'),b=build('b','newReady');
 const diff=await Q.query({operation:'snapshot'},[a,b]);
 for(const [i,analysis] of [a,b].entries()){
   const single=await Q.query({operation:'snapshot'},[analysis]);
   assert.deepEqual(diff.versions[i].rows,single.rows);
   assert.equal(diff.versions[i].rows[0].after.frames[0].excerpts[0].code,i?'newReady':'oldReady');
   assert.equal(diff.versions[i].rows[0].after.frames[0].site,undefined);
 }
 const same=await Q.query({operation:'snapshot'},[a,a]);
 assert.equal(same.total,0);
 assert.deepEqual(same.versions.map(v=>v.total),[1,1]);
 assert.equal(same.versions[0].rows[0].after.boundary.topic,'stable');
});

test('save retains earlier entity setters, field mappings and literal candidates on each pinned side',async()=>{
 const build=(commit,state,extra=[])=>{
   const facts=[],R=require('../lib/semantic-repository');
   R.collect(facts,'src/Orders.java',`package p;
interface Orders extends JpaRepository<Order, Long> {}`);
   R.collect(facts,'src/Order.java',`package p;
@Entity
@Table(name="orders",schema="sales")
class Order {
 @Column(name="state_code")
 String state;
 @Transient String draft;
}`);
   const set=(n,obj,key,value)=>({...call(n,1,null,'p.Order.set'+key),line:n,name:'set'+key,code:obj+'.set'+key+'('+value+')',arguments:[{index:0,code:obj},{index:1,code:value}]});
   const a=analysis('P/orders',sha(commit),[symbol(1,'write','p.App.write'),
    set(2,'order','State','"discarded"'),
    {type:'fact',id:'3',method:'1',file:'src/App.java',line:3,kind:'transformation',expression:'order = new Order()'},
    {type:'fact',id:'4',method:'1',file:'src/App.java',line:4,kind:'transformation',expression:'String state = '+state},
    set(5,'order','State','state'),set(6,'other','State','"wrong"'),set(7,'order','Draft','"draft"'),
    ...extra.map(v=>set(8,'order','State',v)),
    {...call(9,1,null,'p.Orders.save:p.Order(p.Order)'),line:9,name:'save',code:'orders.save(order)',arguments:[{index:1,code:'order'}]},
    set(10,'order','State','"late"')]);
   fs.writeFileSync(path.join(a.dir,'repositories.json'),JSON.stringify(facts));
   return a;
 };
 const before=build('a','"PENDING"'),after=build('b','"READY"');
 const d=await Q.query({operation:'snapshot'},[before,after]);
 const port=d.rows.find(r=>r.category==='port');
 assert.equal(port.after.writes.length,1);assert.equal(port.after.writes[0].line,5);
 assert.equal(port.after.writes[0].columnName,'state_code');
 assert.equal(port.after.writes[0].source.expression,'"READY"');
 const [g]=require('../lib/semantic-effects').summarize(d);
 assert.equal(g.flows[0].field,'state_code');
 assert.equal(g.flows[0].before[0].value,'"PENDING"');
 const multiple=await Q.query({operation:'snapshot'},[build('c','"B"',['"C"'])]);
 assert.equal(multiple.rows[0].after.writes.length,2);
 assert(!require('../lib/semantic-effects').summarize(multiple)[0].flows.some(f=>f.field==='state_code'));
});

test('native SQL constants preserve named, numbered and quoted bindings',async()=>{
 const facts=[],R=require('../lib/semantic-repository');
 R.collect(facts,'src/Queries.java',`package p;
class Queries {
 static final String UPDATE = "update sales.orders set state = :next, note = ':next', total = ?2 where id = ?3";
}`);
 R.collect(facts,'src/Orders.java',`package p;
interface Orders extends JpaRepository<Order, Long> {
 @Query(nativeQuery=true, value=Queries.UPDATE)
 int write(@Param("next") String state, int price, Long id);
}`);
 const a=analysis('P/orders',sha('a'),[symbol(1,'run','p.App.run'),symbol(3,'write','p.Orders.write',{owner:'p.Orders',file:'src/Orders.java',abstract:true}),
   {...call(5,1,3,'p.Orders.write'),name:'write',arguments:['"DONE"','amount','order.id'].map((code,i)=>({index:i+1,code}))}]);
 fs.writeFileSync(path.join(a.dir,'repositories.json'),JSON.stringify(facts));
 const d=await Q.query({operation:'snapshot'},[a]);
 const site=d.rows[0].after;
 assert.equal(site.sqlSource.file,'src/Queries.java');
 assert.deepEqual(site.paramNames,['next','price','id']);
 const parsed=require('../lib/semantic-effects').statement(site);
 assert.deepEqual([...parsed.fields],[['state','"DONE"'],['note',"':next'"],['total','amount']]);
 assert.equal(parsed.condition,'id = order.id');
});

test('listing retains both callers and reads exact uploaded source only when enabled',async()=>{
 const a=analysis('P/check',sha('a'),[
  symbol(1,'http','Api.http'),symbol(3,'listen','Consumer.listen'),symbol(5,'save','Common.save'),
  call(8,1,5,'Common.save'),{...call(9,3,5,'Common.save'),line:3},
  {...call(10,5,null,'JdbcTemplate.update'),line:6,name:'update',code:'jdbc.update(sql)'},
  {type:'port',portType:'db-write',call:'10',method:'5',id:'jdbc',file:'src/App.java',line:6}
 ]);
 require('../lib/semantic-listing').retain(a.dir,'src/App.java',Buffer.from('save();\nreturn;\nsave();\nreturn;\n// retained\njdbc.update(sql);\n// outside'));
 for(const listingSource of [false,true]){
  const d=await Q.query({operation:'snapshot',listingSource},[a]);
  const {methods,excerpts}=d.listings[0];
  assert.equal(excerpts,!listingSource);
  assert.deepEqual(methods.filter(m=>m.calls.some(c=>c.target==='5')).map(m=>m.name).sort(),['Api.http','Consumer.listen']);
  const writer=methods.find(m=>m.name==='Common.save');
  assert.deepEqual(writer.ports,[0]);
  if(listingSource)assert.deepEqual(writer.lines,['// retained','jdbc.update(sql);']);
  else{
   assert(!JSON.stringify(methods).includes('// retained'));
   assert.equal(writer.fragments[0].code,'jdbc.update(sql)');
  }
 }
});
